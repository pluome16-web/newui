import { cookies } from 'next/headers';
import { requireTenant } from '@/lib/tenant';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lastTouchFor } from '@/lib/acquisition';
import { VISITOR_COOKIE, referralCodeFromTouch } from '@/lib/acquisitionSpec';
import { findReferrerByCode } from '@/lib/referralCode';
import { isValidReferralCode, normalizeReferralCodeInput } from '@/lib/referralCodeSpec';

// 每次都要现查,绝不可被静态预渲染(构建期没有数据库)。
export const dynamic = 'force-dynamic';

/**
 * 注册框的邀请码**预填**(PO 2026-09-28:「回落归属可以,但邀请码文本框要自动填上」)。
 *
 * 此前没带码注册时,服务端按 30 天推广来源回落绑上级(ADR-33),而注册框里是空的 ——
 * 玩家以为自己没有上级,注册完却有了。现在把**注册时会回落到的那个码**提前摆进框里。
 *
 * - 判定与注册接口**同一套**:`lastTouchFor` 取这个访客本租户最后一次来源,
 *   `referralCodeFromTouch` 判窗口与是不是推广来源,`findReferrerByCode` 查人。
 *   各写一遍的形态是「框里预填的码 ≠ 注册后实际绑上的人」。
 * - 查得到人才回码。回落码查不到人时注册本来就静默不绑(过期的推广来源),
 *   预填进去反而会被注册框判成「邀请码不存在」挡住注册。
 * - 访客只认自己的 cookie,租户按访问域名解析,**不接受任何传参**;
 *   回的是这个浏览器自己点过的链接里的码,不回推广人是谁。
 * - 取不到一律回 `code: null`,不报错 —— 预填是锦上添花,不许挡注册。
 */
export async function GET(req: Request) {
  try {
    const rl = await ipRateLimit(req, 'refcode-prefill', 30, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('查询过于频繁,请稍后再试', 429);
    const tenant = await requireTenant();
    const visitorId = cookies().get(VISITOR_COOKIE)?.value;
    if (!visitorId) return jsonOk({ code: null });
    const touch = await lastTouchFor(tenant.id, visitorId);
    const code = normalizeReferralCodeInput(referralCodeFromTouch(touch, new Date()));
    if (!isValidReferralCode(code)) return jsonOk({ code: null });
    const referrer = await findReferrerByCode(tenant.id, code);
    return jsonOk({ code: referrer ? code : null });
  } catch (e) {
    return handleError(e);
  }
}
