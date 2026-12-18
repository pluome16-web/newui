// 风控告警 / 审批工作台 / 六合彩注单三张列表的分页夹具**模块**(betting_test 专用)。
// 战役「风控与审计整改」T03。
//
// ── 它造什么 ────────────────────────────────────────────────────────────────
// 一个自建租户 + 一个后台账号(风控查看 / 审批 / 六合彩管理三项权限)+ 会话 + 另一个提交审批的账号,
// 以及每张表都超过两页(每页 20)的数据,专门让「第 3 页」看得出来:
//   · 风控标记 68 条:待处理 45 · 已处理 23;其中 12 条**创建时间完全相同**(只按时间排的话翻页会串);
//   · 审批单 92 条:待我审 43(别人提交的;我自己提交的那 5 条不进待我审,2026-09-21 TW5)· 我提交的 46 · 历史 44;
//   · 六合彩注单 45 注,分在两期(A 期 25 注、B 期 20 注),其中 10 注创建时间完全相同。
// 数字刻意都不是 20 的整数倍,最后一页的条数才看得出对不对。
//
// ── 为什么是模块、不自己清 ────────────────────────────────────────────────
// E2E 与实机验收两处要用**同一份**夹具(测量工具不许换)。收尾由调用方挂:
// E2E 用 `trackTenant`(建出来那一刻就登记),实机验收由人看完再按租户 id 清。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

export const ADMIN_COOKIE = 'bs_admin_session';

/** 夹具里每一类的条数 —— E2E 的期望值只从这里取,不在断言里手抄。 */
export const PAGING_FIXTURE = {
  risk: { open: 45, resolved: 23, sameInstant: 12 },
  approvals: { othersPending: 43, minePending: 5, mineRejected: 41, othersApproved: 3 },
  bets: { drawA: 25, drawB: 20, sameInstant: 10 },
} as const;

export interface PagingFixture {
  tenantId: string;
  adminToken: string;
  operatorId: string;
  drawA: { id: string; issue: string };
  drawB: { id: string; issue: string };
  usernames: string[];
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * @param onTenant 租户一建出来就回调(E2E 在这里 `trackTenant`)—— 收尾要挂在「建出来」那一刻,
 *   建到一半抛了的话,挂在「夹具建完」那一刻会把半个夹具永久留在库里。
 */
export async function buildAdminListPagingFixture(label: string, onTenant?: (tenantId: string) => void): Promise<PagingFixture> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `t03-paging-${stamp}`, name: `T03 列表分页 · ${label}` } });
  const tid = tenant.id;
  onTenant?.(tid);

  const role = await prisma.adminRole.create({
    data: { tenantId: tid, name: `t03-paging-${stamp}`, permissions: ['risk.view', 'risk.resolve', 'approvals.review', 'lottery.manage'] },
  });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `t03-paging-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T03 列表分页', roleId: role.id, isSuper: false },
  });
  const other = await prisma.operator.create({
    data: { tenantId: tid, email: `t03-paging-other-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T03 另一位', roleId: role.id, isSuper: false },
  });
  const adminToken = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(adminToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });

  const users = await Promise.all([0, 1, 2].map((i) =>
    prisma.user.create({ data: { tenantId: tid, username: `t03p${i}-${stamp.slice(-6)}`, passwordHash: 'x'.repeat(60) } })));

  // ── 风控标记 ───────────────────────────────────────────────────────────
  const R = PAGING_FIXTURE.risk;
  const base = Date.now() - 3_600_000;
  const same = new Date(base - 10_000);
  const severities = ['HIGH', 'MEDIUM', 'LOW'] as const;
  await prisma.riskFlag.createMany({
    data: Array.from({ length: R.open + R.resolved }, (_, i) => ({
      tenantId: tid,
      userId: users[i % users.length].id,
      type: 'large_bet',
      // 同一严重度里才比时间 —— 相同时刻那 12 条全放在 MEDIUM 里,排序键真的完全相同。
      severity: i < R.sameInstant ? 'MEDIUM' : severities[i % 3],
      status: i < R.open ? 'OPEN' : 'RESOLVED',
      resolution: i < R.open ? null : 'T03 夹具:已处理',
      detail: { fixture: 't03', n: i },
      createdAt: i < R.sameInstant ? same : new Date(base + i * 1000),
    })),
  });

  // ── 审批单 ─────────────────────────────────────────────────────────────
  // 创建时间都在近一小时内:待审超过 7 天会被读侧顺手判成过期,那就测不到「待我审」的条数了。
  const A = PAGING_FIXTURE.approvals;
  let n = 0;
  const approval = (by: { id: string; email: string }, status: 'PENDING' | 'REJECTED' | 'APPROVED') => {
    n += 1;
    const targetId = `t03-target-${stamp}-${n}`;
    const payload = { userId: users[0].id, username: users[0].username, currency: 'USD', amount: '1.00', opRef: `t03-op-${stamp}-${n}`, reason: `T03 夹具 #${n}` };
    return {
      tenantId: tid, actionKey: 'user.adjust', dedupeKey: `id:${targetId}`,
      activeDedupeKey: status === 'PENDING' ? `id:${targetId}` : null,
      payload, payloadHash: sha256(JSON.stringify(payload)), targetType: 'User', targetId,
      requestedBy: by.id, requestedByLabel: by.email, requiredCount: 2, status,
      failReason: status === 'REJECTED' ? 'T03 夹具:驳回' : null,
      createdAt: new Date(base + n * 1000),
      resolvedAt: status === 'PENDING' ? null : new Date(base + n * 1000 + 500),
    };
  };
  await prisma.approvalRequest.createMany({
    data: [
      ...Array.from({ length: A.othersPending }, () => approval(other, 'PENDING')),
      ...Array.from({ length: A.minePending }, () => approval(op, 'PENDING')),
      ...Array.from({ length: A.mineRejected }, () => approval(op, 'REJECTED')),
      ...Array.from({ length: A.othersApproved }, () => approval(other, 'APPROVED')),
    ],
  });

  // ── 六合彩注单 ─────────────────────────────────────────────────────────
  const B = PAGING_FIXTURE.bets;
  const closeAt = new Date(base - 86_400_000);
  const drawA = await prisma.lotteryDraw.create({ data: { tenantId: tid, issue: `T03-A-${stamp.slice(-6)}`, closeAt, status: 'SETTLED' } });
  const drawB = await prisma.lotteryDraw.create({ data: { tenantId: tid, issue: `T03-B-${stamp.slice(-6)}`, closeAt, status: 'SETTLED' } });
  const betSame = new Date(base - 20_000);
  await prisma.lotteryBet.createMany({
    data: Array.from({ length: B.drawA + B.drawB }, (_, i) => ({
      tenantId: tid,
      userId: users[i % users.length].id,
      drawId: i < B.drawA ? drawA.id : drawB.id,
      play: 'tema', option: String((i % 49) + 1).padStart(2, '0'), oddsMilli: 48_000,
      amountCents: BigInt(100 + i), payoutCents: 0n, status: 'LOST' as const,
      createdAt: i < B.sameInstant ? betSame : new Date(base + i * 1000),
    })),
  });

  return {
    tenantId: tid, adminToken, operatorId: op.id,
    drawA: { id: drawA.id, issue: drawA.issue }, drawB: { id: drawB.id, issue: drawB.issue },
    usernames: users.map((u) => u.username),
  };
}
