import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { submitManualDeposit } from '@/lib/manualDeposit';
import { DepositError } from '@/lib/deposits';
import { ApprovalError } from '@/lib/approvals';
import { writeRejectionAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 运维兜底:把扫链漏掉的链上充值(RPC 断档 / 停机 / 异常)按 txHash 手工补记。
//
// **判定与执行全在人工入账入口**(`manualDeposit.ts` → `manualDepositRun.ts`)—— 上限(没配 = $1,000)· 原因必填 ·
// 链上哈希全平台只入一次 · 审批闸 · 留痕 · `manual_credit` 风控标记都在那里;审批闸开着时,批准后由审批执行器调同一份。
// 逻辑留在这里的话,执行器就得抄一遍,而抄一份必然漂移:表现是「走审批的补记和不走审批的补记,账本长得不一样」。

const schema = z.object({
  network: z.string(),
  txHash: z.string().min(4),
  toAddress: z.string().min(4),
  amount: z.string().min(1), // human token amount (e.g. "12.5")
  logIndex: z.number().int().min(0).optional(),
  // **原因必填**(2026-08-30)。与「调整余额」同一条:这条路凭人输入造钱,
  // 事后追责唯一能问的就是它。`.trim().min(1)` 连纯空白一起拒。
  reason: z.string().trim().min(1, '请填写补记原因').max(200),
});

// ── 参数不合法(还没走到入口)也留痕(2026-09-19,T17)──────────────────────────────
// 入口里的拒绝(金额 / 上限 / 哈希已用过 / 地址不属于本租户 / 不支持的网络 / 提交审批被拒)由入口自己写;
// 这里只写「解析就不合法」的那一种。事务外尽力而为,拒绝本身的状态码与文案不变。入口权限(`adminScope`)在拿到操作员身份之前就抛,这一层不硬造。
const clip = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : null);

async function auditManualCreditRejected(
  admin: { tenantId: string | null; email: string }, reason: string, d: Record<string, unknown>,
) {
  await writeRejectionAudit({
    tenantId: admin.tenantId!, actorLabel: admin.email, action: 'deposit.manualCredit', reason,
    metadata: {
      network: clip(d.network, 32), txHash: clip(d.txHash, 128), toAddress: clip(d.toAddress, 128),
      amount: clip(d.amount, 64), reason: clip(d.reason),
    },
  });
}

export async function POST(req: Request) {
  try {
    const { operator: admin } = await adminScope('deposits.review', { tenantOnly: true });
    const raw: unknown = await req.json();
    const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues[0].message;
      await auditManualCreditRejected(admin, message, rawObj);
      return jsonError(message);
    }
    const d = parsed.data;

    const out = await submitManualDeposit(
      { tenantId: admin.tenantId!, operatorId: admin.id, actorLabel: admin.email },
      { kind: 'manual', network: d.network, txHash: d.txHash, toAddress: d.toAddress, amount: d.amount, logIndex: d.logIndex, reason: d.reason },
    );
    // 闸开着:已建审批单、一分没入。告诉运营等谁批(转审批留痕由入口写)。
    if (out.pending) return jsonOk({ pending: true, requiredCount: out.requiredCount, approverHint: out.approverHint });

    // ⚠️ **风控标记不在这里挂** —— 已搬进执行层(2026-08-31 盘点 #6 → T11 并入人工入账入口)。
    // 留在这一层的话,审批闸打开后走执行器的补记就不再挂标记,而那正是最该被复核的那一批。
    return jsonOk(out.result);
  } catch (e) {
    if (e instanceof DepositError) return jsonError(e.message);
    if (e instanceof ApprovalError) return jsonError(e.message, 409);
    return handleError(e);
  }
}
