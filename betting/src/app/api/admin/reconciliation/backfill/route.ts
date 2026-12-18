import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listBackfillJobs, listBackfillTargets, startBackfill, cancelBackfill } from '@/lib/reconBackfill';
import { BACKFILL_MAX_DAYS, BACKFILL_UNSUPPORTED } from '@/lib/reconBackfillSpec';

/**
 * 对账「历史回补」任务(T9c 第②段,战役「对账优化」,台账 D-580 · D-581)。权限 `recon.manage`,
 * 租户只信会话(`tenantOnly: true`),不信传参;发起 / 取消写审计(不审批:回补不动钱,与熔断重跑同例)。
 *
 * - `GET`:本租户最近的回补任务(状态 · 进度 · 失败那天与原因 · 与上一轮结论不同的格数)+ 能发起回补的链 / 通道 +
 *   不给回补的几项与原因 + 单次最多几天。
 * - `POST { action: 'start', dimension: 'CRYPTO:<链>' | 'FIAT:<通道>', fromDate, toDate }`:发起。
 *   校验(≤31 天 · 不含今天 / 未来 · 已开通 · 本租户无未结束任务)在 `reconBackfillSpec.validateBackfillStart`,
 *   不过 → 400 带原因;并发点两次只成一个(服务层按租户加锁)。
 * - `POST { action: 'cancel', id }`:取消排队中 / 进行中的任务;别的租户的任务 id 与不存在同一个 404;已结束 → 409。
 *   一个 POST 两个动作的形态与差错台熔断接口(`circuit-breaks`,`{ id, action }`)同一惯例。
 */

export async function GET() {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const [jobs, targets] = await Promise.all([listBackfillJobs(tenantId), listBackfillTargets(tenantId)]);
    return jsonOk({ jobs, targets, unsupported: BACKFILL_UNSUPPORTED, maxDays: BACKFILL_MAX_DAYS });
  } catch (e) {
    return handleError(e);
  }
}

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('start'),
    dimension: z.string().min(1).max(60),
    fromDate: z.string().min(1).max(10),
    toDate: z.string().min(1).max(10),
  }),
  z.object({ action: z.literal('cancel'), id: z.string().min(1).max(64) }),
]);

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const parsed = postSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const who = { tenantId: operator.tenantId!, actor: operator.id, actorLabel: operator.email };
    if (parsed.data.action === 'start') {
      const job = await startBackfill({ ...who, dimension: parsed.data.dimension, fromDate: parsed.data.fromDate, toDate: parsed.data.toDate });
      return jsonOk({ id: job.id, status: job.status, progressTotal: job.progressTotal });
    }
    const job = await cancelBackfill({ ...who, id: parsed.data.id });
    return jsonOk({ id: job.id, status: job.status, progressDone: job.progressDone });
  } catch (e) {
    return handleError(e);
  }
}
