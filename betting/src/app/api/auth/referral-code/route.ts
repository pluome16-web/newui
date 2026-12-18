import { requireTenant } from '@/lib/tenant';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { findReferrerByCode } from '@/lib/referralCode';
import { isValidReferralCode, normalizeReferralCodeInput } from '@/lib/referralCodeSpec';

// 每次都要现查,绝不可被静态预渲染(构建期没有数据库)。
export const dynamic = 'force-dynamic';

/**
 * 注册框的邀请码**实时校验**(2026-09-11,返佣盘点 #5 + PO「注册时要能填推广码」)。
 *
 * 此前注册框只要地址里带着码就显示「已应用」,码写错、链接被截断也照样说已应用,
 * 注册后静默不绑定 —— 玩家与推广人都以为绑上了。现在框里说「有效」的前提是这里查到了人。
 *
 * - 未登录可调(注册前),租户按访问域名解析(`requireTenant`),**不接受传参指定租户**;
 * - 只回答「有没有」,**不回推广人是谁** —— 否则就是一台按码查人的枚举器;
 * - 按 IP 限流。码空间是 32^10,枚举本来就不现实,限流挡的是刷接口。
 * - 注册接口会用**同一个函数**再核一次,这里只是让玩家提交前就知道。
 */
export async function GET(req: Request) {
  try {
    const rl = await ipRateLimit(req, 'refcode-check', 60, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('查询过于频繁,请稍后再试', 429);
    const tenant = await requireTenant();
    const code = normalizeReferralCodeInput(new URL(req.url).searchParams.get('code'));
    if (!isValidReferralCode(code)) return jsonOk({ valid: false, reason: 'malformed' });
    const referrer = await findReferrerByCode(tenant.id, code);
    return jsonOk({ valid: referrer !== null, reason: referrer ? null : 'not_found' });
  } catch (e) {
    return handleError(e);
  }
}
