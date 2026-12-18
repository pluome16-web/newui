import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { dryRunRule, MAX_WINDOW_DAYS } from '@/lib/promoDryRun';

// 规则预演(地基批 5)。**只读、零副作用**:不写任何表、不占任何幂等锚。
//
// 为什么是 POST 而不是 GET:规则配置(spec)是个大对象,塞进 query string 既难看
// 又会被各层日志原样记下来。POST 不代表它会写数据。
//
// **收 spec 而不是只收 ruleId**:向导里还没保存的草稿也要能预演 ——
// 只认已保存规则的话,运营得先存一条再看,而那会留下一堆没人清理的草稿。
// 租户来自会话(`tenantOnly`),预演只能看自己租户的事件。

const schema = z.object({
  spec: z.unknown(),
  days: z.number().int().min(1).max(MAX_WINDOW_DAYS),
  /** 已保存规则的 id。没有它就查不到这条规则的额度与存量限领次数(向导草稿属于这种)。 */
  ruleId: z.string().min(1).optional(),
}).strict();

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(`参数错误(窗口最多 ${MAX_WINDOW_DAYS} 天)`);

    const r = await dryRunRule({
      tenantId: operator.tenantId!,
      spec: parsed.data.spec,
      days: parsed.data.days,
      ...(parsed.data.ruleId ? { ruleId: parsed.data.ruleId } : {}),
    });
    return jsonOk({
      ...r,
      totalCents: r.totalCents.toString(),
      // 口径说明随结果一起返回,**不放在前端文案里** —— 放前端的话,
      // 换一个调用方(AI 建活动)就会丢掉这句话,而数字照旧被当成承诺。
      //
      // ⚠️ 2026-08-09 勘误:原文写「这是上界估算:不模拟活动预算扣减、不模拟每人限领上限」。
      // 三道闸现在**真的模拟了**,那句话已经不真 —— 留着它会让运营把一个已经
      // 扣过闸的数字继续当成上界,从而把预算配得偏大。
      caveat: '这是估算,不是承诺:活动预算、每人限领、风控拦截都已按真实数据模拟,'
        + '仍未模拟的是活动之间的互斥与并发抢额度;'
        + '玩家档位/标签类条件按当前状态近似(历史档位没有留存)。',
    });
  } catch (e) {
    return handleError(e);
  }
}
