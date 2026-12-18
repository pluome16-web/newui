import { z } from 'zod';
import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { tenantPayoutSecret, noteObservedTreasury } from '@/lib/custody';
import { isValidTronAddress } from '@/lib/tronRead';
import { claimQueuedPayouts, isManualPayout, markPayoutSent, releasePayoutClaim, WithdrawalError } from '@/lib/withdrawals';
import { noteSignerAuthFailure, clearSignerAuthFailure } from '@/lib/signerAuth';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// M2 signer protocol. The tenant's signer daemon (holding the treasury private
// key, on the tenant's host — NEVER the platform) authenticates with the tenant
// slug + payout secret, atomically CLAIMS queued payouts, signs+broadcasts on its
// own, then reports the txHash. Platform never signs / holds the key.

export const dynamic = 'force-dynamic';

function safeEq(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Throttle secret attempts per (slug, IP) so the payout secret can't be brute-forced
// online (WD-4). A legitimate signer polls ~6×/min; 120/min leaves huge headroom.
async function throttled(req: Request, slug: string | null): Promise<boolean> {
  const { ok } = await ipRateLimit(req, `payouts:${slug ?? 'none'}`, 120, 60_000);
  return !ok;
}

/**
 * 认证。**失败时区分「后台没配密钥」与「密钥对不上」并记一笔**(2026-09-01)——
 * 此前两者都只是 `null`,而平台侧把它们和「签名器根本没在跑」显示成同一句话
 * 「未在线」。2026-09-01 实撞:签名器带着旧密钥连敲一小时,后台一个字都没说,
 * 最后靠人从签名器日志、数据库、链上三个方向对出来。
 * **平台在第一次 401 的那一秒就已经知道了**,只是把这个信息丢掉了。
 *
 * 只在 slug 解析到**真实租户**时才记 —— 否则猜个 slug 就能往库里造行。
 */
async function authTenant(slug: string | null, presented: string | null) {
  if (!slug || !presented) return null;
  const tenant = await prisma.tenant.findFirst({ where: { slug } });
  if (!tenant) return null; // 租户都不存在 —— 不记,那是噪音不是故障
  const secret = tenantPayoutSecret(tenant);
  if (!secret) { await noteSignerAuthFailure(tenant.id, 'no_secret'); return null; }
  if (!safeEq(secret, presented)) { await noteSignerAuthFailure(tenant.id, 'mismatch'); return null; }
  // 认证成功 → 清掉失败记录。**这一步是硬性的**:不清就会变成一行永远红的提示。
  await clearSignerAuthFailure(tenant.id);
  return tenant;
}

// GET ?tenant=<slug> + x-payout-secret → claim & return this tenant's queued payouts.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get('tenant');
    if (await throttled(req, slug)) return jsonError('请求过于频繁', 429);
    const tenant = await authTenant(slug, req.headers.get('x-payout-secret'));
    if (!tenant) return jsonError('未授权', 401);
    // M1(人工打款)下**不发单**。这不是洁癖:领单会给这笔挂 10 分钟排他锁,而运营
    // 同时在「提现审核」页手动打款 —— 两边都以为自己该付,链上就是两笔。
    // 拒的是**领单**,不是回报(见 POST):真在飞的那笔必须还能报回 txHash,
    // 否则切模式的瞬间会把「链上已打出去」的单子永远卡在待打款,那才是真的双付。
    if (isManualPayout(tenant)) {
      return jsonError('本租户为人工打款模式(M1),不派发出款单。要改用签名器自动出款,请在后台「提现规则 → 链上出款」把打款方式切回自动', 409);
    }
    // Heartbeat: the tenant's signer polled us → it's alive (surfaced on the services page).
    // value = the signer's self-reported supervisor (pm2/systemd/…) for the services page.
    const supervisor = req.headers.get('x-supervisor') || 'unmanaged';
    await prisma.systemState.upsert({ where: { key: `signer:${tenant.id}` }, create: { key: `signer:${tenant.id}`, value: supervisor }, update: { value: supervisor } }).catch(() => {});
    // 签名器自报的国库地址(批五 · 偿付能力资产侧)。已过 payoutSecret 认证,来源可信;
    // 格式仍要校验(错的丢弃,不写库)。best-effort:记不下来不影响领单。
    const evmAddr = (req.headers.get('x-signer-addr-evm') ?? '').trim();
    const tronAddr = (req.headers.get('x-signer-addr-tron') ?? '').trim();
    const obs: { evm?: string; tron?: string } = {};
    if (/^0x[0-9a-fA-F]{40}$/.test(evmAddr)) obs.evm = evmAddr;
    if (isValidTronAddress(tronAddr)) obs.tron = tronAddr;
    if (obs.evm || obs.tron) await noteObservedTreasury(tenant, obs).catch(() => {});
    const payouts = await claimQueuedPayouts(tenant.id);
    return jsonOk({ payouts });
  } catch (e) {
    return handleError(e);
  }
}

const postSchema = z.object({
  tenant: z.string(),
  id: z.string(),
  txHash: z.string().optional(),
  release: z.boolean().optional(), // signer couldn't broadcast → release claim to retry
  // 释放原因(签名器自报,数据不是指令):计次落库,运营在提现审核页看得到。
  // 旧签名器不带它照常工作(PRD payout-reliability 决定 2)。
  reason: z.string().max(500).optional(),
});

export async function POST(req: Request) {
  try {
    const parsed = postSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (await throttled(req, parsed.data.tenant)) return jsonError('请求过于频繁', 429);
    const tenant = await authTenant(parsed.data.tenant, req.headers.get('x-payout-secret'));
    if (!tenant) return jsonError('未授权', 401);
    const { id, txHash, release, reason } = parsed.data;

    if (release) {
      const ok = await releasePayoutClaim(id, tenant.id, reason);
      return jsonOk({ released: ok });
    }
    if (!txHash) return jsonError('缺少 txHash');
    await markPayoutSent({ transactionId: id, tenantId: tenant.id, isPlatform: false, txHash, actorLabel: 'M2 signer' });
    return jsonOk({ ok: true });
  } catch (e) {
    if (e instanceof WithdrawalError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
