import { requireUser } from '@/lib/auth';
import { jsonOk, handleError } from '@/lib/api';
import { getBonusSummary } from '@/lib/bonus';
import { evaluateHolds } from '@/lib/promoWithdrawalHolds';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from '@/lib/tenant';
import { promoRuleNamesForGrants } from '@/lib/promoPlayer';
import { BONUS_SOURCE_LABEL as SOURCE_LABEL } from '@/lib/bonusGrantSource';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';

const USD = ACCOUNT_CURRENCY;
const fmt = (c: bigint) => fromMinorUnits(c, USD);

// 奖金来源标签(VIP 四件套 + 常见活动)**只有一份**,在 `bonusGrantSource.ts` ——
// 后台发放记录的「来源」列读的是同一张表(2026-09-09)。各写一遍的失败形态很具体:
// 同一笔生日礼金,玩家看到「生日礼金」而运营看到别的词,两处代码单看都对。

// 每笔奖金原来还带着「打码范围」两个字段(`scope` / `wagerScope`),2026-09-11 随奖金中心那一块
// 一起删了(PO 定,PRD `2026-09-11-venue-name-vendor-only` §3.4)—— 只喂那一块的字段不留着没人读。

// Player's bonus wallet: locked total + active grants (with wagering progress)
// + resolved history. Read-only — bonuses arrive via deposit/cashback/manual
// grants (优惠码兑换已于 2026-07 下线)。
export async function GET() {
  try {
    const user = await requireUser();
    const s = await getBonusSummary(user.tenantId, user.id);
    // L3 执行器发的 grant `sourceType='promo'`(2c C6):SOURCE_LABEL 没这一档,
    // 回落 campaignName 对迁移产物尚可(锚指回旧活动),但**纯新建规则没有来源活动**,
    // name 会是空 —— 玩家看到一笔"无名奖金"。按 sourceRef 反查规则名。
    const ruleNames = await promoRuleNamesForGrants(user.tenantId, user.id, s.active);
    // 出款条件:整段取不回来就当没有,不让奖金中心整页失败。
    const tenant = await tenantById(user.tenantId);
    const holds = await evaluateHolds({
      tenantId: user.tenantId, userId: user.id,
      // 时区取不到就用**平台默认那一个值**(不是裸 0)—— 全站只许有一把尺子,
      // 各写一个默认的形态是「同一个租户在两个页面上看到两个时刻」。
      tzOffsetMin: tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN,
    }).catch(() => ({ blockMessage: null, review: [], rows: [] as Awaited<ReturnType<typeof evaluateHolds>>['rows'] }));
    return jsonOk({
      lockedCents: s.lockedCents.toString(),
      lockedDisplay: fmt(s.lockedCents),
      active: s.active.map((a, i) => ({
        id: a.id,
        name: (a.sourceType === 'promo' && a.sourceRef ? ruleNames.get(a.sourceRef) : undefined)
          ?? (a.sourceType && SOURCE_LABEL[a.sourceType])
          ?? a.campaignName,
        position: i, // 0 = 进行中,>0 = 排队序号
        amount: fmt(a.amountCents),
        required: fmt(a.requiredCents),
        progress: fmt(a.progressCents),
        progressPct: a.requiredCents > 0n ? Number((a.progressCents * 100n) / a.requiredCents) : 100,
        expiresAt: a.expiresAt,
      })),
      // ── 出款条件(2026-09-11,积木台批 2)────────────────────────────────
      // **玩家必须看得到自己背着什么** —— 提现被挡的那一刻才第一次知道,他的结论是
      // 「平台在无故扣我的钱」。不挡人的(人工稽核)同样要显示:提现被审时他得知道为什么。
      // 取不回来就给空数组,不让整页失败(与上面取活动名同一条口径 ——
      // 原注释指的「打码范围那一段」已随奖金中心改版删掉,2026-09-12 汇流时改指现存的那一处)。
      withdrawalHolds: holds.rows
        .filter((r) => r.line)
        .map((r) => ({ id: r.id, ruleName: r.ruleName, kind: r.kind, blocking: r.blocking, text: r.line! })),
      history: s.history.map((h) => ({
        id: h.id,
        status: h.status,
        amount: fmt(h.amountCents),
        converted: fmt(h.convertedCents),
        createdAt: h.createdAt,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}
