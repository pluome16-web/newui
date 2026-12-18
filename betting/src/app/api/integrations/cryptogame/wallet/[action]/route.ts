import { NextResponse } from 'next/server';
import { cgVerifyInbound, cgConfigured, cgIpAllowed, cgClientIp } from '@/integrations/cryptogame/signing';
import { cgAuthenticate, cgBet, cgWin, cgRollback, CgWalletError, CgError } from '@/integrations/cryptogame/wallet';
import { providerGamesAvailable } from '@/lib/deploymentMode';
import { ensureProviderIntegration } from '@/lib/providerIntegration';
import { CRYPTOGAME_PROVIDER } from '@/lib/providerGames';
import { recordUnsupported } from '@/lib/providerUnsupported';
import { recordInboundReject } from '@/lib/providerInboundReject';
import { cgVerifyRejectReason } from '@/lib/providerInboundRejectSpec';

// cryptogame 无缝钱包回调面(对方手册 §5)。对方 POST 到
// {walletBaseUrl}/{authenticate|bet|win|rollback},四头 HMAC 签名。
//
// **平台级端点**:不走租户 Host 路由 —— 对方只认识平台一个回调地址,租户从
// 玩家身份反查(聚合网关的中心化形态,PRD §3.1)。
// **rawBody 原文验签**:必须先 req.text() 再 parse;parse-再-stringify 会毁签名。

export const dynamic = 'force-dynamic';

// 入站留痕:外部对接边界必须有**我方独立证据**,不能只听对方口述。
// 2026-07-29 联调实测:对方 launch 报「平台鉴权暂不可用」,而我方零日志 ——
// 「他们到底有没有打进来」无从判断,排障停摆。四条回调量很小,恒开不构成噪声。
function cgLog(action: string, ip: string | null, outcome: string) {
  console.log(`[cryptogame] ← ${action} ip=${ip ?? '?'} ${outcome}`);
}

function cg(body: Record<string, unknown>) {
  // 对方语义:HTTP 恒 200,业务结果在 code 字段。
  return NextResponse.json(body, { status: 200 });
}
function cgErr(code: number, message: string) {
  return cg({ code, message });
}

export async function POST(req: Request, { params }: { params: { action: string } }) {
  const ip = cgClientIp(req.headers);
  // A2(维持原判):自托管实例不提供三方游戏。实例转发是网关的后置批次,
  // 落地时这道闸改为"转发到平台网关",不是删掉(PRD §1)。
  // ── 进门之前的每一条拒绝都经 `recordInboundReject` 落计数 + 节流告警(2026-09-15 T01 · 盘点 #14)──
  // 此前这些分支只有 `cgLog` 一行(非 JSON 那条连日志都没有):对方回调主机时钟一偏,全部回调 1004,
  // 唯一信号是玩家投诉。**回对方的码一个都没改**;记录点自己绝不抛。
  if (!providerGamesAvailable()) {
    await recordInboundReject(CRYPTOGAME_PROVIDER, 'not_available', { action: params.action, ip });
    return NextResponse.json({ code: 1007, message: 'not_available_on_instance' }, { status: 404 });
  }
  // IP 白名单(签名之外的第二道锁,口径见 signing.ts):不配 = 不启用;
  // 配了则回环恒放行、清单外与取不到来源的一律 1009(与对方侧同码,便于两边排障对齐)。
  if (!cgIpAllowed(ip, process.env.CRYPTOGAME_ALLOWED_IPS)) {
    cgLog(params.action, ip, `拒:IP 不在白名单(当前清单=${process.env.CRYPTOGAME_ALLOWED_IPS ?? '未配'})`);
    await recordInboundReject(CRYPTOGAME_PROVIDER, 'ip_forbidden', { action: params.action, ip });
    return cgErr(CgError.IP_FORBIDDEN, 'ip_forbidden');
  }
  // 快照先就位:cgConfigured() 与验签用的密钥都是同步取的,进程刚起时没有快照会把第一笔回调误拒一次(D-07)
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER);
  if (!cgConfigured()) {
    cgLog(params.action, ip, '拒:凭据未配置');
    await recordInboundReject(CRYPTOGAME_PROVIDER, 'not_configured', { action: params.action, ip });
    return cgErr(CgError.BUSY, 'provider_not_configured');
  }

  const rawBody = await req.text();
  const v = await cgVerifyInbound(req, rawBody); // method + path 也在签名串里(见 signing.ts)
  if (!v.ok) {
    cgLog(params.action, ip, `拒:验签失败 ${v.code} ${v.message}`);
    await recordInboundReject(CRYPTOGAME_PROVIDER, cgVerifyRejectReason(v.message), { action: params.action, ip });
    return cgErr(v.code, v.message);
  }
  cgLog(params.action, ip, '验签通过');

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody || '{}') as Record<string, unknown>;
  } catch {
    cgLog(params.action, ip, '拒:body 不是 JSON');
    await recordInboundReject(CRYPTOGAME_PROVIDER, 'invalid_json', { action: params.action, ip });
    return cgErr(CgError.BAD_PARAMS, 'invalid_json');
  }
  // 鉴权身份只认请求头(对方手册 §3):body 里的 operatorId 一律忽略,防越权。
  delete body.operatorId;

  // bet.placed / round.settled 都是 batch 档 —— 投递由调度器 `promo-dispatch`(15s)
  // 统一消费,这里不做即时推送(与 PP 路由同口径)。
  try {
    switch (params.action) {
      case 'authenticate':
        return cg({ code: CgError.OK, ...(await cgAuthenticate(body)) });
      case 'bet':
        return cg({ code: CgError.OK, ...(await cgBet(body)) });
      case 'win':
        return cg({ code: CgError.OK, ...(await cgWin(body)) });
      case 'rollback':
        return cg({ code: CgError.OK, ...(await cgRollback(body)) });
      default:
        // **未实现动词的统一记录点**(task-09,盘点 #5)。此前这条分支连一行日志都没有 ——
        // 对方哪天开始打我方没实现的动词,零信号,直到玩家投诉。
        // 记录 ≠ 受理:照样拒,只是这件事从此有人看得见(服务状况页 + opsAlert 节流告警)。
        // 位置:在拒绝已经决定之后,**不是**前置检查 —— 绝不许挪到幂等短路之前。
        await recordUnsupported(CRYPTOGAME_PROVIDER, params.action);
        return cgErr(CgError.BAD_PARAMS, 'unknown_action');
    }
  } catch (e) {
    if (e instanceof CgWalletError) {
      cgLog(params.action, ip, `业务拒绝 ${e.code} ${e.message}`);
      return cgErr(e.code, e.message);
    }
    console.error('[cryptogame] wallet error:', e);
    return cgErr(CgError.BUSY, 'internal_error');
  }
}
