import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { parseRuleSpec } from '@/lib/promoRules';
import { previewPlayerPromotion } from '@/lib/promoPlayer';
import { headline, termChips, toCopyTerms } from '@/lib/promoPlayerCopy';

// 「玩家会看到什么」预览(AI 建活动 D 段)。**只读、零副作用**:草稿还没保存,
// 这里把 spec 翻成玩家侧那张卡的文案再返回。
//
// 为什么在服务端翻而不是在浏览器里翻:翻译函数(`ruleToPromo`)与玩家活动页是**同一个**,
// 它在服务端。搬一份到浏览器就是第二份文案 —— 而漂移的那一份通常是玩家看的那份。

const schema = z.object({
  spec: z.unknown(),
  displayName: z.string().min(1).max(80),
}).strict();

export async function POST(req: Request) {
  try {
    await adminScope('marketing.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const spec = parseRuleSpec(parsed.data.spec);
    if (!spec.ok) return jsonError(`活动配置不合法:${spec.issues.join('; ')}`);

    const { promo, hidden } = previewPlayerPromotion(spec.spec, parsed.data.displayName);
    // 换算走共享层(分 → 美元),与玩家页同一份 —— 各写一遍会让两处显示的钱不一样。
    const copy = { kind: promo.kind, description: promo.description, terms: toCopyTerms(promo.terms), progress: null };
    // 句子在服务端就拼好 —— 后台是 antd、玩家页是 Aurora,能共享的是「说什么」,
    // 不是「长什么样」。返回文本,由后台自己摆版式。
    return jsonOk({
      name: promo.name,
      kind: promo.kind,
      headline: headline(copy),
      chips: termChips(copy),
      eventTerms: promo.terms.eventTerms,
      // 提现附加条件是**玩家卡上单独一块**,预览也要分开给 —— 合进 eventTerms 的话,
      // 运营在预览里看到的版式与玩家真正看到的不是一回事。
      withdrawalTerms: promo.terms.withdrawalTerms,
      tiers: copy.terms.tiers,
      ladderPercents: copy.terms.ladderPercents,
      endsAt: promo.endsAt,
      /** 非空 = 这条活动**根本不会出现**在玩家活动页上,原因在这句话里。 */
      hidden,
    });
  } catch (e) {
    return handleError(e);
  }
}
