import 'server-only';
import { prisma } from './prisma';
import { currentRequestIp } from './audit';

/**
 * 后台**批量改玩家账号状态**(封禁 / 解封)。PRD `2026-09-06-tenant-user-list` §3.6。
 *
 * ── 为什么抽成服务层,而不是留在路由里 ──────────────────────────────────────
 * 与 `adminAdjust.ts` 同一个理由:留在路由里的话,唯一能验它的方式是起一个实例打 HTTP,
 * 而这段逻辑承重的三件事(**租户收敛** / **幂等** / **审计逐人**)全是静默失败型 ——
 * 串租户会让运营封掉别家的玩家,而两边代码单看都对。抽出来之后 E2E 能直接调它。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **租户收敛在查询里,不在校验里**:他租的 id 混进 `userIds` 就是查不到,
 *    静默跳过而不是报错 —— 那是越权尝试,不该给它任何回音(报错本身就是一个探测器)。
 * ② **已经是目标状态的不动、也不写审计**。写了的话,同一个人的封禁历史里会多出一条
 *    "什么也没发生"的记录,而事后追责正是靠逐条读这段历史。
 *    这条同时让本函数**幂等**:同一批投两次,第二次 changed=0。
 * ③ **状态与审计同一个事务**。分开写的话,中途失败会留下"人封了、审计没落"的行,
 *    而那正是最需要证据的一批。
 *
 * **不走审批闸**(PO 2026-09-06 拍板):封禁完全可逆(解封是同样一键的逆操作),
 * 而闸上现有 6 个动作全是不可逆或动钱的;更硬的一条是 —— 只给批量挂而单个不挂,
 * 等于装一道运营一个一个点就能绕过去的闸。
 */
export interface BulkStatusResult {
  /** 真的被改动的人数 */
  changed: number;
  /** 本来就是目标状态、因而没动也没写审计的人数 */
  skipped: number;
  /** 落到的状态 */
  status: 'ACTIVE' | 'SUSPENDED';
}

export async function bulkSetUserStatus(args: {
  tenantId: string;
  userIds: string[];
  /** true = 封禁(SUSPENDED),false = 解封(ACTIVE) */
  ban: boolean;
  actorLabel: string;
  /** 操作来源 IP。不传时自己取(路由里传不传都行;E2E 里没有请求上下文,取到 undefined)。 */
  ip?: string;
}): Promise<BulkStatusResult> {
  const next = args.ban ? 'SUSPENDED' : 'ACTIVE';
  // ① 租户收敛:他租的 id 在这里就查不出来,后面所有步骤都碰不到它们。
  const rows = await prisma.user.findMany({
    where: { id: { in: args.userIds }, tenantId: args.tenantId },
    select: { id: true, status: true },
  });
  // ② 已是目标状态的跳过 —— 这条同时构成幂等。
  const targets = rows.filter((u) => u.status !== next).map((u) => u.id);
  const skipped = rows.length - targets.length;

  if (targets.length > 0) {
    const ip = args.ip ?? currentRequestIp();
    // ③ 同一个事务。审计走 createMany 而不是循环 writeAudit:后者是几百次串行 insert,
    //    而且落在事务之外。
    await prisma.$transaction([
      prisma.user.updateMany({
        where: { id: { in: targets }, tenantId: args.tenantId },
        data: { status: next },
      }),
      prisma.auditLog.createMany({
        data: targets.map((id) => ({
          tenantId: args.tenantId,
          actorLabel: args.actorLabel,
          // **与单个封禁同一个 action 名**,不另起 `user.bulkBan` —— 审计页是按 targetId
          // 查"这个人被谁封过"的,换个名字那段历史就断了。批量的事实记进 metadata。
          action: args.ban ? 'user.ban' : 'user.unban',
          targetType: 'user',
          targetId: id,
          metadata: { bulk: true, batchSize: targets.length },
          ip,
        })),
      }),
    ]);
  }
  return { changed: targets.length, skipped, status: next };
}
