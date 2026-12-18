import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { adjustUserBalance, AdminAdjustError } from '@/lib/adminAdjust';
import { requireApproval, ApprovalError } from '@/lib/approvals';
import { writeAudit, writeRejectionAudit, writePendingApprovalAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { parseUserStatus } from '@/lib/adminUserListSpec';
import { TELEGRAM_FIELD } from '@/lib/identitySpec';
import { listAdminUsers } from '@/lib/adminUserList';
import { bulkSetUserStatus } from '@/lib/adminUserBulk';
import { releaseFundsHold } from '@/lib/fundsHold';

export async function GET(req: Request) {
  try {
    const { operator, tenantFilter } = await adminScope('users.view', { tenantOnly: true });
    const params = new URL(req.url).searchParams;
    // 读侧实现搬到了 `@/lib/adminUserList`(2026-08-27)——**页面要服务端直出首屏,
    // 就得能直接调它**,而服务端组件不能反过来 HTTP 调自己的接口。这里只剩「解析参数」。
    // 参数的宽容口径没变:值不合法一律忽略而不是报错(它们来自前端下拉);
    // `status` 走 `parseUserStatus` —— **认不出来的值当「没筛」,不当「筛一个不存在的档」**。
    // 后者的表现是列表空着且不报错,而运营分不出是「没有这种人」还是「筛坏了」
    //(2026-08-03 流失分那次实机缺陷的同类,教训见 adminUserListSpec 文件头)。
    const users = await listAdminUsers({
      tenantFilter,
      operatorTenantId: operator.tenantId,
      q: params.get('q'),
      valueBand: params.get('valueBand'),
      customerTier: params.get('customerTier'),
      lifecycle: params.get('lifecycle'),
      status: parseUserStatus(params.get('status')),
      byChurn: params.get('sort') === 'churn',
      // 分页(2026-09-09,A1-04):改之前读侧 `take: 100` 硬截断、整条链路无 skip ——
      // 运营在用户管理页永远只看得到 100 个玩家。口径在 `fundsListSpec.parseFundsPage`。
      page: params.get('page'),
      pageSize: params.get('pageSize'),
      // 按上级筛(2026-09-11,返佣盘点 #6):代理问「我名下有哪些人」,运营在这里列得出来。
      referrer: params.get('referrer'),
    });
    return jsonOk(users);
  } catch (e) {
    return handleError(e);
  }
}

// 标签值约束(B2 打标签):非空、≤30 字、每用户 ≤20 个(防批量打标签把数组打爆)。
// 消费方是营销条件 `player.tags in`(字符串精确匹配),故 trim 后原样存,不做大小写归一 ——
// 联想下拉已足够防手误,静默归一反而让运营看到的和存的不一样。
const tagStr = z.string().trim().min(1, '标签不能为空').max(30, '标签不超过 30 字');
const TAG_CAP = 20;

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ban'), userId: z.string() }),
  z.object({ action: z.literal('unban'), userId: z.string() }),
  // 抽屉单个编辑:整体替换该用户的标签(编辑器语义)。
  z.object({ action: z.literal('setTags'), userId: z.string(), tags: z.array(tagStr).max(TAG_CAP, `每个用户最多 ${TAG_CAP} 个标签`) }),
  // 列表批量:给一批用户**追加**一个标签(并集去重,幂等 —— 重复提交不重复追加)。
  z.object({ action: z.literal('bulkTag'), userIds: z.array(z.string()).min(1).max(500), tag: tagStr }),
  // ── 批量封禁 / 解封(2026-09-06,PRD `2026-09-06-tenant-user-list` §3.6)────────
  // 上限与 bulkTag 同档(500)。**不走审批闸**(PO 拍板):封禁完全可逆(解封是同样一键的
  // 逆操作),而闸上现有 6 个动作全是不可逆或动钱的;更硬的一条是——只给批量挂而单个不挂,
  // 等于装一道能从旁边绕过去的闸(运营一个一个点就跳过了)。要挂就得两条路径一起挂,
  // 那是另一轮的事(审批闸按**单个 targetId** 去重与固化 payload,批量没有单一 target)。
  z.object({ action: z.literal('bulkBan'), userIds: z.array(z.string()).min(1).max(500) }),
  z.object({ action: z.literal('bulkUnban'), userIds: z.array(z.string()).min(1).max(500) }),
  // ── 后台改玩家主数据:**只有 Telegram 这一个字段**(2026-08-29 用户拍板)────────
  // 账号名不给改(它是登录凭据,改了玩家自己登不进来)、昵称不给改(玩家自己的东西)、
  // 邮箱更不给改(它是找回密码的凭据,后台能改邮箱 = 后台能夺号)。
  // 留 Telegram 的理由:玩家在客服会话里报的联系方式常常是口述的,自己填错了要人帮忙纠。
  // 口径与玩家自己那条改资料的路径**同一份**(`telegramField`),各写一遍必漂。
  z.object({ action: z.literal('setTelegram'), userId: z.string(), telegram: TELEGRAM_FIELD.nullable() }),
  // ── 解除资金保护(T08,PRD §3.3)──────────────────────────────────────────
  // 权限是本路由的 `users.manage`,**不是 `users.view`** ——「能查看 ≠ 能放行」,
  // 与「能封号 ≠ 能发钱」同一条。原因必填在这里校验一次(zod),服务层再校验一次
  // trim 后非空 —— 前端那个禁用按钮只省往返,不算校验。
  z.object({ action: z.literal('releaseFundsHold'), userId: z.string(), note: z.string().trim().min(1, '请填写解除原因').max(200) }),
  z.object({
    action: z.literal('adjust'), userId: z.string(), currency: z.string(), amount: z.string(),
    // 幂等钥匙:由后台弹窗生成,重试/双击/刷新重提都带同一个值(见 rewards.ts keys.adminAdjust)
    opRef: z.string().min(8).max(64),
    // 审计要能回答「为什么调」。自由文本:各租户口径不同,预置下拉只会逼运营选一个不准确的
    reason: z.string().trim().min(1, '请填写调整原因').max(200),
  }),
]);

// ── 被拒的资金类尝试也留痕(2026-09-19,T17)─────────────────────────────────────
// 调额有一批**路由层**的拒绝(权限不足 / 参数不合法 / 越租户),
// 服务层看不到它们 —— 业务函数根本没被调用。写 `<原动作>.rejected`,`rejectReason` 是给运营看的原因原文。
// 事务外尽力而为(`writeRejectionAudit` 吞掉自己的失败),拒绝本身的状态码与文案一字不变。
// 调额超上限 / 预算不足 / 金额为 0 这一批在服务层(`adminAdjust.ts`)写,直接点与审批通过后执行共用。
//
// 覆盖不到的一种:`adminScope('users.manage')` 那道闸(整个接口的入口权限)在拿到操作员身份**之前**就抛,
// 这一层没有身份可记,不硬造。
const REJECT_AUDITED = ['adjust'] as const;
type RejectAudited = (typeof REJECT_AUDITED)[number];
const rejectedBase = (_a: RejectAudited) => 'user.adjust';
const clip = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : null);

async function auditUserRejected(
  admin: { tenantId: string | null; email: string }, action: RejectAudited, reason: string,
  detail: { userId?: unknown; currency?: unknown; amount?: unknown; opRef?: unknown; reason?: unknown; note?: unknown },
) {
  await writeRejectionAudit({
    tenantId: admin.tenantId!, actorLabel: admin.email, action: rejectedBase(action),
    targetType: 'user', targetId: clip(detail.userId, 64) ?? undefined, reason,
    metadata: {
      currency: clip(detail.currency, 16), amountInput: clip(detail.amount, 64), opRef: clip(detail.opRef, 64),
      reason: clip(detail.reason), note: clip(detail.note),
    },
  });
}

export async function POST(req: Request) {
  try {
    const { operator: admin, isPlatform } = await adminScope('users.manage', { tenantOnly: true });
    const raw: unknown = await req.json();
    const parsed = actionSchema.safeParse(raw);
    if (!parsed.success) {
      // 调额 / 解绑的参数不合法(原因为空、金额缺失…)也记一条:zod 的第一条消息就是给运营看的原因原文。
      const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const act = REJECT_AUDITED.find((a) => a === rawObj.action);
      if (act) await auditUserRejected(admin, act, parsed.error.issues[0]?.message ?? '参数错误', rawObj);
      return jsonError('参数错误');
    }
    const body = parsed.data;

    // ── 批量封禁 / 解封(先于单用户分支:它们没有单一 userId)────────────────────
    // 逻辑在 `adminUserBulk.ts`(租户收敛 / 幂等 / 审计逐人 / 同事务),路由只剩解析与调用 ——
    // 抽出去的理由与 `adminAdjust` 同:留在路由里就只能起实例打 HTTP 才验得了,
    // 而这段承重的三件事全是静默失败型。**不走审批闸**,依据见服务层那段注释与 PRD §3.6。
    if (body.action === 'bulkBan' || body.action === 'bulkUnban') {
      // 本路由 `tenantOnly: true`,平台管理员在 adminScope 那关已被拒 —— tenantId 必有值。
      const r = await bulkSetUserStatus({
        tenantId: admin.tenantId!, userIds: body.userIds,
        ban: body.action === 'bulkBan', actorLabel: admin.email,
      });
      return jsonOk(r);
    }

    // ── 批量打标签(先于单用户分支:它没有单一 userId)──────────────────────────
    if (body.action === 'bulkTag') {
      // 本路由 `tenantOnly: true`,平台管理员在 adminScope 那关已被拒 —— admin.tenantId 必有值,
      // 作用域直接钉本租户(此前留的 isPlatform 分支是永远走不到的死代码,2026-07-29 审查清理)。
      const users = await prisma.user.findMany({
        where: { id: { in: body.userIds }, tenantId: admin.tenantId! },
        select: { id: true, tags: true },
      });
      let tagged = 0, capped = 0;
      const updates: { id: string; tags: string[] }[] = [];
      for (const u of users) {
        if (u.tags.includes(body.tag)) continue; // 幂等:已有即跳过
        if (u.tags.length >= TAG_CAP) { capped += 1; continue; }
        updates.push({ id: u.id, tags: [...u.tags, body.tag] });
        tagged += 1;
      }
      // 一个事务批量落:要么整批成功要么零写入(≤500 行,量级无虞)。
      if (updates.length > 0) {
        await prisma.$transaction(updates.map((u) => prisma.user.update({ where: { id: u.id }, data: { tags: u.tags } })));
      }
      await writeAudit({
        tenantId: admin.tenantId!, actorLabel: admin.email, action: 'user.bulkTag', targetType: 'user',
        metadata: { tag: body.tag, requested: body.userIds.length, tagged, capped },
      });
      return jsonOk({ tagged, capped, skipped: users.length - tagged - capped });
    }

    const target = await prisma.user.findUnique({ where: { id: body.userId } });
    if (!target) return jsonError('用户不存在', 404);
    // Only platform operators may act across tenants; a tenant operator (incl. a
    // tenant super) is confined to its own tenant.
    if (!isPlatform && target.tenantId !== admin.tenantId) {
      if ((REJECT_AUDITED as readonly string[]).includes(body.action)) {
        await auditUserRejected(admin, body.action as RejectAudited, '无权操作(目标玩家不属于本租户)', body);
      }
      return jsonError('无权操作', 403);
    }

    if (body.action === 'setTags') {
      const tags = [...new Set(body.tags)]; // 去重后整体替换
      await prisma.user.update({ where: { id: target.id }, data: { tags } });
      await writeAudit({ tenantId: target.tenantId, actorLabel: admin.email, action: 'user.setTags', targetType: 'user', targetId: target.id, metadata: { tags } });
      return jsonOk({ tags });
    }

    if (body.action === 'setTelegram') {
      // 空串当成清空(输入框清干净就是「他没有 Telegram」),不是存一个空字符串 ——
      // 后者在客服核身那里会显示成「已填写但看不出来」,而实际什么都没有。
      const next = body.telegram?.trim() ? body.telegram.trim() : null;
      // **改前值要进审计**:事后追责必须能回答「原来是什么、谁改的」。
      // 只记新值的话,一次恶意改动在日志里和一次正常纠错长得一模一样。
      await prisma.user.update({ where: { id: target.id }, data: { telegram: next } });
      await writeAudit({
        tenantId: target.tenantId, actorLabel: admin.email, action: 'user.setTelegram',
        targetType: 'user', targetId: target.id, metadata: { before: target.telegram, after: next },
      });
      return jsonOk({ telegram: next });
    }

    if (body.action === 'releaseFundsHold') {
      // 作用域用 `target.tenantId`(它已经过了上面那道跨租户闸),不信任何传参。
      // 清空三列 + 写审计**同事务**在服务层 —— 路由只解析与调用。
      const r = await releaseFundsHold({
        tenantId: target.tenantId, userId: target.id, actorLabel: admin.email, note: body.note,
      });
      // 已经不在保护态 = 幂等成功(并发双击,或刚被一笔充值抵平),文案要说清是哪一种,
      // 否则运营会以为自己刚放行了一个其实早就放开的人。
      return jsonOk({ released: r.released, reason: r.reason });
    }

    if (body.action === 'ban' || body.action === 'unban') {
      const status = body.action === 'ban' ? 'SUSPENDED' : 'ACTIVE';
      await prisma.user.update({ where: { id: target.id }, data: { status } });
      await writeAudit({ tenantId: target.tenantId, actorLabel: admin.email, action: `user.${body.action}`, targetType: 'user', targetId: target.id });
      return jsonOk({ status });
    }

    // ── 以下是调整余额 ──────────────────────────────────────────────────────
    // 发钱的权限与封号**分开**(2026-07-27):持 users.manage 但没有 users.adjust 的到此为止。
    if (!hasPermission(admin, 'users.adjust')) {
      await auditUserRejected(admin, 'adjust', '无权调整用户余额', body);
      return jsonError('无权调整用户余额', 403);
    }

    // ── 审批闸 ──────────────────────────────────────────────────────────────
    // 闸关着时返回 null,下面照旧直接调(行为与改造前一致)。
    let pending: Awaited<ReturnType<typeof requireApproval>>;
    try {
      pending = await requireApproval({
        tenantId: target.tenantId,
        actionKey: 'user.adjust',
        targetId: target.id,
        operatorId: admin.id,
        operatorLabel: admin.email,
        payload: {
          userId: target.id, username: target.username, currency: body.currency,
          amount: body.amount,
          // opRef 是幂等锚,**提交时固化** —— 执行时现生成的话重复执行会发两次钱。
          opRef: body.opRef, reason: body.reason,
        },
      });
    } catch (e) {
      // 提交审批被拒(如「该操作已在审批中」)也留痕;原样再抛,拒绝本身不变。
      if (e instanceof ApprovalError) await auditUserRejected(admin, 'adjust', e.message, body);
      throw e;
    }
    if (pending) {
      // 转审批留痕:`approval.submit` 那条只带 payloadHash,不带金额与原因 ——
      // 事后要回答「谁申请了给谁调多少、为什么」得靠这一条(T17)。
      await writePendingApprovalAudit({
        tenantId: target.tenantId, actorLabel: admin.email, action: 'user.adjust',
        targetType: 'user', targetId: target.id, approvalId: pending.id, requiredCount: pending.requiredCount,
        metadata: { currency: body.currency, amountInput: body.amount, reason: body.reason, opRef: body.opRef },
      });
      return jsonOk({ pending: true, requiredCount: pending.requiredCount, approverHint: pending.approverHint });
    }

    // 执行逻辑在 `adminAdjust.ts`(2026-08-02 抽出)—— 审批闸的执行器要调同一份。
    // 路由这层只剩:权限、找人、调用 —— 审计与风控标记跟着业务逻辑走(盘点 #6)。
    const r = await adjustUserBalance({
      tenantId: target.tenantId, userId: target.id, currency: body.currency, amount: body.amount,
      opRef: body.opRef, reason: body.reason, actorLabel: admin.email,
    });

    // 幂等短路:这次请求没有再动钱(重复提交/双击),直接回报结果。
    if (r.duplicated) return jsonOk({ duplicated: true, adjusted: r.adjusted, currency: r.currency });

    // ⚠️ **审计不在这里写** —— 它已经搬进 `adjustUserBalance`(2026-08-31 盘点 #6)。
    // 留在这一层的话,审批闸打开后走执行器的那些笔就没有 `user.adjust` 审计,
    // 而那正是最该被复核的那一批。原委见服务层那段注释。
    return jsonOk({ adjusted: r.adjusted, currency: r.currency });
  } catch (e) {
    if (e instanceof AdminAdjustError || e instanceof ApprovalError) return jsonError(e.message, 400);
    if (e instanceof Error && e.message === 'INSUFFICIENT_FUNDS') return jsonError('用户余额不足,无法扣减', 400);
    return handleError(e);
  }
}
