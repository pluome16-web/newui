// T15 实机走查的**一次性夹具**(betting_test 专用,2026-09-20 战役「风控与审计整改」批 1 · T15)。
//
// 造一个租户:三名操作员(发起人 `lottery.manage` / 复核员 `lottery.review` / 设置管理员 `settings.manage`)
// 各带一个程序化会话,外加三期已封盘且有注单的期次 —— 一期挂着作废申请(用来看「作废待确认」标签、
// 发起人本人的置灰按钮、复核员的确认 / 驳回按钮),两期干净(用来发起)。
//
// 用法(实机走查完必跑 `--purge`,按 slug 前缀 `t15-live-` 把造过的租户全删掉):
//   BASE 无关,直接连库:npx tsx scripts/t15-live-fixture.ts
//   npx tsx scripts/t15-live-fixture.ts --purge
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { requestDrawVoid } from '../src/lib/lotteryVoidApproval';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const SLUG_PREFIX = 't15-live-';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function purge() {
  const rows = await prisma.tenant.findMany({ where: { slug: { startsWith: SLUG_PREFIX } }, select: { id: true, slug: true } });
  for (const t of rows) {
    await prisma.lotteryBet.deleteMany({ where: { tenantId: t.id } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
    console.log('已删除租户', t.slug);
  }
  console.log(`purge 完成,删了 ${rows.length} 个`);
}

async function main() {
  if (process.argv.includes('--purge')) { await purge(); return; }
  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `${SLUG_PREFIX}${stamp}`, name: 'T15 实机走查' } });
  const mkOp = async (tag: string, perms: string[]) => {
    const role = await prisma.adminRole.create({ data: { tenantId: t.id, name: `t15l-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId: t.id, email: `t15l-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T15 ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });
    return { id: op.id, label: op.email, token };
  };
  // 发起人另给 `lottery.view` / `lottery.enter`,否则开奖管理页进不去(菜单权限)。
  const submitter = await mkOp('submit', ['lottery.manage', 'lottery.view', 'lottery.enter', 'dashboard.view']);
  const reviewer = await mkOp('review', ['lottery.review', 'lottery.view', 'dashboard.view']);
  const settings = await mkOp('settings', ['settings.manage', 'dashboard.view']);
  // **两把权限都有**的那一位:走查「发起人本人看到的置灰说明」用 —— 他发起,又有审核权,
  // 于是「确认作废」那颗按钮要置灰并说得出为什么(点不动又不说话的按钮,运营只会以为页面坏了)。
  const both = await mkOp('both', ['lottery.manage', 'lottery.review', 'lottery.view', 'dashboard.view']);

  const mkDraw = async (n: number) => {
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `t15l-p-${stamp}-${n}`, passwordHash: 'x'.repeat(60) } });
    const d = await prisma.lotteryDraw.create({
      data: {
        tenantId: t.id, lotteryCode: 'hk6', issue: `T15L-${stamp}-${n}`, status: 'CLOSED',
        closeAt: new Date(Date.now() - 60_000 * n), drawDate: '2026-09-01', reviewersRequired: 1,
      },
    });
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: 'USD', userId: u.id });
      const ea = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
      const ha = await getOrCreateAccount(tx, { tenantId: t.id, type: 'HOUSE', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 't15-live-fixture:走查夹具,可反复跑', tenantId: t.id, type: 'DEPOSIT',
        metadata: { reason: 't15-live' }, postings: [{ account: ea, amount: -5_000n }, { account: ua, amount: 5_000n }],
      });
      await postJournal(tx, {
        repeatable: 't15-live-fixture:走查夹具,可反复跑', tenantId: t.id, type: 'BET',
        metadata: { reason: 't15-live-bet' }, postings: [{ account: ua, amount: -1_000n }, { account: ha, amount: 1_000n }],
      });
      await tx.lotteryBet.create({
        data: {
          tenantId: t.id, userId: u.id, drawId: d.id, play: 'tema', option: '07', oddsMilli: 48_995,
          amountCents: 1_000n, status: 'PENDING',
        },
      });
    });
    return d;
  };
  const d1 = await mkDraw(1);
  const d2 = await mkDraw(2);
  await mkDraw(3);
  // 第一期先挂一张作废申请:走查时看「作废待确认」标签、发起人那颗置灰按钮、复核员的两颗按钮。
  await requestDrawVoid({
    tenantId: t.id, operator: { id: submitter.id, label: submitter.label }, drawId: d1.id,
    reason: '官方公告本期延期开奖,本期投注全额退回',
  });

  // 第二期由「两把权限都有」的那位发起:他自己那颗「确认作废」必须是置灰 + 说得出原因。
  await requestDrawVoid({
    tenantId: t.id, operator: { id: both.id, label: both.label }, drawId: d2.id,
    reason: '这一期由我自己发起,用来看置灰说明',
  });

  console.log(JSON.stringify({
    tenantId: t.id, slug: t.slug,
    submitterToken: submitter.token, reviewerToken: reviewer.token,
    settingsToken: settings.token, bothToken: both.token,
    pendingDraw: d1.issue, selfPendingDraw: d2.issue,
  }, null, 2));
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
