// T19 实机走查夹具(betting_test 专用,**跑完手动删**)。
// 造一个租户 + 三处入口各一行数据,并程序化签一个后台会话(不涉及密码)。
// 用法:BASE 实例指向 betting_test 时 —— npx tsx scripts/t19-live-fixture.ts
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function main() {
  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `t19-live-${stamp}`, name: 'T19 实机', config: {} } });
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `t19live-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const role = await prisma.adminRole.create({
    data: {
      tenantId: t.id, name: `t19-live-${stamp}`,
      permissions: ['lottery.manage', 'lottery.review', 'lottery.enter', 'withdrawals.view', 'withdrawals.review', 'marketing.manage', 'marketing.view'],
    },
  });
  const op = await prisma.operator.create({
    data: { tenantId: t.id, email: `t19live-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T19 实机', roleId: role.id, isSuper: true },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 86_400_000) } });

  const draw = await prisma.lotteryDraw.create({
    data: {
      tenantId: t.id, lotteryCode: 'hk6', issue: `2026-${String(stamp).slice(-3)}`, status: 'SETTLED',
      closeAt: new Date(stamp - 86_400_000), drawDate: '2026-09-01', drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7,
      betCount: 3, betCents: 12_345n, payoutCents: 4_000n, settledAt: new Date(stamp - 3_600_000),
    },
  });
  await prisma.lotteryBet.create({
    data: {
      tenantId: t.id, userId: u.id, drawId: draw.id, play: 'tema', option: '8', oddsMilli: 40_000,
      amountCents: 12_345n, payoutCents: 0n, status: 'LOST', settledAt: new Date(stamp - 3_600_000),
    },
  });
  const wtx = await prisma.transaction.create({
    data: {
      tenantId: t.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'QUEUED',
      amount: 25_000n, currency: 'USD', network: 'ARBITRUM', toAddress: `0x${'a'.repeat(40)}`, metadata: { netCents: '24500' },
    },
  });
  const stalled = await prisma.transaction.create({
    data: {
      tenantId: t.id, userId: u.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'STALLED',
      amount: 8_000n, currency: 'USD', network: 'ARBITRUM', toAddress: `0x${'b'.repeat(40)}`,
      payoutAttempts: 3, payoutError: '金库余额不足', metadata: { netCents: '7500' },
    },
  });
  const grant = await prisma.$transaction(async (tx) => {
    const b = await getOrCreateAccount(tx, { tenantId: t.id, type: 'BONUS', currency: 'USD', userId: u.id });
    const e = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
    const gid = crypto.randomUUID();
    const entry = await postJournal(tx, {
      tenantId: t.id, type: 'ADJUSTMENT', idempotencyKey: `bonus:grant:${gid}`,
      metadata: { reason: 'bonus_grant', sourceType: 'manual' },
      postings: [{ account: e, amount: -8_800n }, { account: b, amount: 8_800n }],
    });
    return tx.bonusGrant.create({
      data: {
        id: gid, tenantId: t.id, userId: u.id, currency: 'USD', amountCents: 8_800n,
        wageringRequiredCents: 26_400n, wageringProgressCents: 5_000n, sourceType: 'manual',
        grantJournalId: entry.id, expiresAt: new Date(stamp + 7 * 86_400_000),
      },
    });
  });
  console.log(JSON.stringify({
    tenantId: t.id, slug: t.slug, token, drawId: draw.id, queued: wtx.id, stalled: stalled.id, grant: grant.id, op: op.email,
  }, null, 2));
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
