// 系统账户余额快照(批三 v2)E2E —— betting_test 专用。
//
// 这条用例是 PRD 2026-08-25 §4 的「并发一致性」验收:它验的不是吞吐(那归
// bench-concurrency),是**并发之下账还平不平** —— 批三动了账本原语的写入形状,
// 最怕的失败形态就是"快了,但账悄悄歪了"。
//
// 断言的三层,一层比一层强:
//   ① 写侧真的不碰系统账户了(下注期间快照纹丝不动)—— 改动生效的直接证据;
//   ② 汇总之后,快照 == 分录求和 —— 快照机制本身是对的;
//   ③ 全体账户余额之和 == 0 —— 双分录的全局不变量,在"玩家实时 + 系统快照"
//      两种更新方式并存后仍然成立(这是最容易被两套口径撕开的地方)。
//
// 另附防穿透回归:并发挤兑一个小额玩家,超出的被拒、余额不为负 ——
// 批三把玩家余额更新从 Prisma update 换成了裸 SQL,这道闸必须还在。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-ledger-rollup.ts

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { rollupSystemBalances } from '../src/lib/systemBalanceRollup';
import { playGame } from '../src/games/engine';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CUR = 'USD';
const PLAYERS = 8;
const BETS_PER_PLAYER = 25;

function check(label: string, cond: boolean, extra = '') {
  if (!cond) { console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

async function sumPostings(accountId: string): Promise<bigint> {
  const r = await prisma.$queryRaw<Array<{ s: string }>>`
    SELECT COALESCE(SUM(amount), 0)::numeric::text AS s FROM "Posting" WHERE "accountId" = ${accountId}`;
  return BigInt(r[0]?.s ?? '0');
}

async function main() {
  const slug = `e2e-rollup-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Rollup E2E', config: {} } });
  const userIds: string[] = [];

  try {
    // 夹具:8 个玩家各充 $100(经账本,快照与分录此刻一致)
    for (let i = 0; i < PLAYERS; i++) {
      const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-p${i}`, passwordHash: 'x'.repeat(60) } });
      userIds.push(u.id);
      await prisma.$transaction(async (tx) => {
        const ua = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: CUR, userId: u.id });
        const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR });
        await postJournal(tx, {
          repeatable: 'e2e-ledger-rollup 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
          tenantId: tenant.id, type: 'DEPOSIT', reference: `${slug}:seed:${i}`,
          postings: [{ account: ext, amount: -10_000n }, { account: ua, amount: 10_000n }],
        });
      });
    }
    await rollupSystemBalances(); // 让快照追平充值,给 ① 一个干净的起点

    const houseBefore = await prisma.account.findFirst({
      where: { tenantId: tenant.id, type: 'HOUSE', currency: CUR }, select: { id: true, balance: true },
    });
    const extBefore = await prisma.account.findFirst({
      where: { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR }, select: { id: true, balance: true },
    });
    // HOUSE 账户在第一笔下注时才建 —— 没有它就以 0n 起算(充值只动 EXTERNAL)
    const houseSnapBefore = houseBefore?.balance ?? 0n;

    // 并发下注:8 路 × 25 注
    await Promise.all(userIds.map(async (uid) => {
      for (let i = 0; i < BETS_PER_PLAYER; i++) {
        await playGame({
          gameCode: 'dice', userId: uid, tenantId: tenant.id, currency: CUR,
          betAmount: 100n, params: { target: 50, direction: 'over' }, tenant,
        }).catch(() => { /* 余额不足等业务拒绝不算失败,一致性由下面的总账断言兜底 */ });
      }
    }));

    // ── ① 写侧不再碰系统账户:200 笔下注之后快照必须纹丝不动 ─────────────────
    const houseAfterBets = await prisma.account.findFirst({
      where: { tenantId: tenant.id, type: 'HOUSE', currency: CUR }, select: { id: true, balance: true },
    });
    check('①下注期间庄家快照纹丝不动(写侧确实不抢那一行了)',
      (houseAfterBets?.balance ?? 0n) === houseSnapBefore,
      `${houseSnapBefore} → ${houseAfterBets?.balance ?? 0n}`);
    check('①但分录在正常产生(不是没下注)',
      (await prisma.gameRound.count({ where: { tenantId: tenant.id } })) === PLAYERS * BETS_PER_PLAYER,
      `${await prisma.gameRound.count({ where: { tenantId: tenant.id } })} 局`);

    // ── ② 汇总之后快照 == 分录求和 ─────────────────────────────────────────
    const { refreshed } = await rollupSystemBalances();
    check('②汇总真的刷了行(不是空转)', refreshed > 0, `${refreshed} 行`);
    for (const acc of [houseAfterBets, extBefore]) {
      if (!acc) continue;
      const fresh = await prisma.account.findUnique({ where: { id: acc.id }, select: { balance: true, type: true } });
      const expect = await sumPostings(acc.id);
      check(`②快照 == 分录求和(${fresh?.type})`, fresh?.balance === expect, `${fresh?.balance} vs ${expect}`);
    }

    // ── ③ 全局不变量:本租户全部账户余额之和 == 0 ─────────────────────────
    // 玩家(实时)与系统(快照,刚刷平)两种更新方式并存后,双分录总和必须仍是 0。
    const total = await prisma.$queryRaw<Array<{ s: string }>>`
      SELECT COALESCE(SUM(balance), 0)::numeric::text AS s FROM "Account" WHERE "tenantId" = ${tenant.id}`;
    check('③全体账户余额之和为 0(双分录全局不变量)', BigInt(total[0].s) === 0n, total[0].s);

    // ── ④ 防穿透回归:并发挤兑小额玩家,不许穿成负数 ───────────────────────
    const poor = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-poor`, passwordHash: 'x'.repeat(60) } });
    userIds.push(poor.id);
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: CUR, userId: poor.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        repeatable: 'e2e-ledger-rollup 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tenant.id, type: 'DEPOSIT', reference: `${slug}:poor`,
        postings: [{ account: ext, amount: -300n }, { account: ua, amount: 300n }],
      });
    });
    // $3 的本金,8 路并发各打一注 $1:最多成 3 注,绝不能负
    const results = await Promise.allSettled(Array.from({ length: 8 }, () =>
      playGame({ gameCode: 'dice', userId: poor.id, tenantId: tenant.id, currency: CUR, betAmount: 100n, params: { target: 98, direction: 'over' }, tenant })));
    const rejected = results.filter((r) => r.status === 'rejected').length;
    // ⚠️ **中奖会把这条断言变成偶发红,而红的原因与防穿透无关**(2026-08-31 实撞)。
    // dice / target:98 / over 是约 2% 中奖率、约 49 倍赔付 —— 8 注里只要有一注中了,
    // 账户当场多出约 $49,后面的注全都过得去,`rejected` 掉到 0。至少中一注约 15%,
    // 也就是**每七次全量回归就有一次红在这里**。它现在进了 CI 闸,而偶发红最坏的后果
    // 不是这一次白跑,是把人训练成「重跑一次就好」—— 那时真的穿透了也会被重跑掉。
    // 所以按「这一轮有没有中奖」分流:没中(常态)才要求拒够;中了就只验不变量。
    // 不变量(下面两条:不许为负 · 与分录一致)在两种情形下都必须成立,那才是防穿透的本体。
    const won = results.some((r) => r.status === 'fulfilled' && r.value.payout > 0n);
    const poorAcc = await prisma.account.findFirst({ where: { tenantId: tenant.id, userId: poor.id, type: 'USER' }, select: { balance: true, id: true } });
    check('④超出本金的并发注被拒(防穿透仍在)', won || rejected >= 5,
      won ? `本轮有注中奖(赔付进账),拒绝数不成立,只验不变量` : `拒了 ${rejected}/8`);
    check('④玩家余额没有穿成负数', (poorAcc?.balance ?? 0n) >= 0n, `${poorAcc?.balance}`);
    check('④玩家实时余额与分录一致(裸 SQL 版更新没有丢账)',
      poorAcc ? poorAcc.balance === (await sumPostings(poorAcc.id)) : false,
      `${poorAcc?.balance}`);
  } finally {
    await prisma.seedState.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.eventDispatch.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.notification.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.riskFlag.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameRound.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tenant.id } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.account.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
  console.log(process.exitCode ? '\n系统账户快照 E2E:有失败\n' : '\n系统账户快照 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
