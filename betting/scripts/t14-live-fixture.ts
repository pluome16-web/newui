// T14 实机走查的一次性夹具(战役「风控与审计整改」批 1)。
// 造一个租户 + 三名操作员 + 程序化会话,并把审批待办页要看的几种形态各摆一条:
// 待审的「公告修改」(新动作的摘要渲染)· 已过期 · 执行失败(原因文案)· 提交人收件箱里的三条站内信。
// 只连 betting_test;跑完把 slug 与两个 cookie 打印出来,走查完手动删租户。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { sweepStale } from '../src/lib/approvals';
import { assertTestDb } from './assertTestDb';
import { purgeTenants } from './e2eCleanup';

assertTestDb();

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** `--purge`:把本脚本造过的租户全删掉(slug 前缀 `t14-live-`)。走查完必删,别留在共享库里。 */
async function purge() {
  const rows = await prisma.tenant.findMany({ where: { slug: { startsWith: 't14-live-' } }, select: { id: true, slug: true } });
  await purgeTenants(rows.map((r) => r.id));
  console.log(`已删除 ${rows.length} 个走查租户:${rows.map((r) => r.slug).join(', ') || '(无)'}`);
  const left = await prisma.tenant.count({ where: { slug: { startsWith: 't14-live-' } } });
  console.log(`删后回查剩余:${left}`);
}

async function main() {
  if (process.argv.includes('--purge')) { await purge(); await prisma.$disconnect(); return; }
  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `t14-live-${stamp}`, name: 'T14 实机走查' } });
  const tenantId = t.id;

  const mkOp = async (perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t14-live-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t14-${tag}-${stamp}@live.local`, passwordHash: 'x'.repeat(60), name: `T14 ${tag}`, roleId: role.id },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 86_400_000) } });
    return { op, token };
  };

  const submitter = await mkOp(['users.view', 'users.adjust', 'notifications.manage', 'settings.manage', 'approvals.review'], 'submitter');
  const approver = await mkOp(['approvals.review', 'settings.manage'], 'approver');

  await updateTenantConfig(tenantId, (cfg) => {
    cfg.approvals = { enabled: true, required: Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1])) };
  });

  const ann = await prisma.announcement.create({
    data: { tenantId, title: '国庆活动公告', body: '原正文:10 月 1 日至 7 日全场返水翻倍。', pinned: false, published: true, createdBy: submitter.op.email },
  });
  const user = await prisma.user.create({ data: { tenantId, username: `t14live${stamp}`, passwordHash: 'x'.repeat(60) } });

  const mk = (actionKey: string, payload: object, extra: Record<string, unknown>) => prisma.approvalRequest.create({
    data: {
      tenantId, actionKey, payload: payload as never, payloadHash: crypto.randomUUID(),
      dedupeKey: crypto.randomUUID(), activeDedupeKey: null,
      targetType: 'X', requestedBy: submitter.op.id, requestedByLabel: submitter.op.email, requiredCount: 1,
      ...extra,
    } as never,
  });

  // ① 待审的「公告修改」—— 新动作的摘要渲染
  await mk('announcement.edit', {
    announcementId: ann.id, title: '国庆活动公告', body: '新正文:10 月 1 日至 7 日全场返水三倍,上不封顶。',
    published: true, fields: ['正文'],
  }, { targetId: ann.id, targetType: 'Announcement', status: 'PENDING', activeDedupeKey: crypto.randomUUID() });

  // ② 待审的「调整用户余额」—— 对照:老动作长什么样
  await mk('user.adjust', {
    userId: user.id, username: user.username, currency: 'USD', amount: '25.00',
    opRef: crypto.randomUUID(), reason: '玩家反馈活动奖金未到账,核实后补发',
  }, { targetId: user.id, targetType: 'User', status: 'PENDING', activeDedupeKey: crypto.randomUUID() });

  // ③ 已过期 —— 终态原因文案
  await mk('user.adjust', {
    userId: user.id, username: user.username, currency: 'USD', amount: '10.00',
    opRef: crypto.randomUUID(), reason: '过期样例',
  }, {
    targetId: user.id, targetType: 'User', status: 'EXPIRED',
    failReason: '超过 7 天无人处理,已自动过期', resolvedAt: new Date(),
    createdAt: new Date(Date.now() - 8 * 86_400_000),
  });

  // ④ 执行失败(执行前重核没过)—— T14 新增的那一类原因文案,要能在列表里读得懂
  await mk('user.adjust', {
    userId: user.id, username: user.username, currency: 'USD', amount: '88.00',
    opRef: crypto.randomUUID(), reason: '重核失败样例',
  }, {
    targetId: user.id, targetType: 'User', status: 'FAILED',
    failReason: `投票人 T14 approver(${approver.op.email})已被停用,其批准作废 —— 请重新提交`,
    resolvedAt: new Date(),
  });

  // ⑤ 提交人收件箱里的结局通知。
  // ⚠️ **走真实路径**(造两条已经烂掉的在途单 + 跑一次惰性清扫),不在这里手写正文 ——
  // 手写的话走查看到的是夹具的文案,而不是 `notifySubmitter` 真正会发出去的那一份
  // (第一版就是这样,三条的结尾都写成了「执行失败」那一档的话)。
  await mk('user.adjust', {
    userId: user.id, username: user.username, currency: 'USD', amount: '3.00',
    opRef: crypto.randomUUID(), reason: '过期通知样例',
  }, {
    targetId: user.id, targetType: 'User', status: 'PENDING', activeDedupeKey: crypto.randomUUID(),
    createdAt: new Date(Date.now() - 8 * 86_400_000),
  });
  await mk('user.adjust', {
    userId: user.id, username: user.username, currency: 'USD', amount: '4.00',
    opRef: crypto.randomUUID(), reason: '中断通知样例',
  }, {
    targetId: user.id, targetType: 'User', status: 'EXECUTING', activeDedupeKey: crypto.randomUUID(),
    executingAt: new Date(Date.now() - 30 * 60_000),
  });
  await sweepStale(tenantId);

  console.log(JSON.stringify({
    tenantId, slug: t.slug,
    submitterCookie: submitter.token, submitterEmail: submitter.op.email,
    approverCookie: approver.token, approverEmail: approver.op.email,
  }, null, 2));
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
