import 'server-only';
import { DomainError } from '@/lib/domainError';
import { mintLaunchToken } from '@/lib/providerGames';
import type { GameAggregator, GameSummary, LaunchArgs } from '@/integrations/gameAggregator';
import { CRYPTOGAME_PROVIDER, cgApiBase, cgConfigured, cgOutboundHeaders } from './signing';
import { cgCurrency } from './wallet';
import { getProviderGame } from '@/lib/providerGames';
import { ensureProviderIntegration } from '@/lib/providerIntegration';

// cryptogame 出站客户端:launch(对方手册 §4)与对账拉取(对账文档 §4)共用一个
// 带签名的 POST。凭据未配置时 launch 报清晰的"未接入",不装死也不 500。

export class CgApiError extends DomainError {
  constructor(public code: number, message: string) { super(message); }
}

async function cgPost<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 快照就位,cgConfigured()/cgApiBase()/出站加签的同步取值才可信(D-07)
  if (!cgConfigured() || !cgApiBase()) {
    throw new CgApiError(-1, '游戏供应商尚未接入 —— 平台后台「游戏供应商」→ cryptogame 的接口地址 / 运营商账号 / 签名密钥未配齐');
  }
  const rawBody = JSON.stringify(payload);
  const res = await fetch(`${cgApiBase()}${path}`, {
    method: 'POST',
    headers: cgOutboundHeaders(path, rawBody), // path 参与签名,必须与实际请求逐字一致
    body: rawBody,
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => null)) as { code?: number; message?: string; data?: T } | null;
  if (!json || json.code !== 0) throw new CgApiError(json?.code ?? -1, json?.message ?? `provider_http_${res.status}`);
  return json.data as T;
}

export class CryptoGameAggregator implements GameAggregator {
  name = CRYPTOGAME_PROVIDER;

  async listGames(): Promise<GameSummary[]> {
    // 目录以本地 ProviderGame 为准(对方 game/list 接口无定义,清单 Q13 已问)。
    return [];
  }

  /** 我方铸 token → 调对方 launch → 对方回调 authenticate 换身份 → 返回 gameUrl。 */
  async launchUrl(args: LaunchArgs): Promise<string> {
    await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // cgCurrency() 在 cgPost 之前就被同步取用(D-07)
    const game = await getProviderGame(args.gameCode);
    if (!game || game.provider !== CRYPTOGAME_PROVIDER) throw new Error('游戏不存在');
    const token = await mintLaunchToken({
      provider: CRYPTOGAME_PROVIDER,
      tenantId: args.tenantId,
      userId: args.userId,
      gameCode: args.gameCode,
      currency: cgCurrency(),
    });
    const data = await cgLaunchPost({
      token,
      gameCode: game.externalCode,
      currency: cgCurrency(),
      lang: args.language || 'zh',
      // 端类型如实透传:对方不校验、原样交给游戏前端渲染,写死 web 会让手机玩家拿到桌面布局
      platform: args.platform ?? 'web',
    });
    if (!data?.gameUrl) throw new Error('供应商未返回 gameUrl');
    return data.gameUrl;
  }
}

/** launch 专用:把对方的错误码翻成运营/玩家看得懂的原因(对方 2026-07-27 补齐 §4 码表)。
 *  此前一律抛同一句话 —— 玩家点不开游戏时,客服无法区分「这款没给我们开」和「玩家会话失效」。
 *
 *  ⚠️ **2026-08-17 修一处反向映射(数同类)**:这里原来把 `1002` 写成「玩家会话已失效,
 *  请重新进入游戏」。对方 §6 明写 **1002 = 玩家不存在(不可恢复,re-launch 无效)**、
 *  1010 才是会话失效(可恢复) —— 两者**处置方式相反**,对方文档专门警告勿混用,
 *  而 `wallet.ts` 顶部我方自己也写着这条规矩:入站侧 2026-07-28 就拆开了,
 *  **出站 launch 这一处漏了**。代价是实撞出来的:演示环境首次联通时对方回 1002,
 *  玩家看到的是「请重新进入游戏」,于是所有人(包括我)都去反复重进 ——
 *  而 1002 重进一万次也不会好,真实原因在别处(见下)。
 *
 *  **1002 的现实成因**:对方在 launch 期间要回调我方 `/authenticate` 用 token 换玩家身份。
 *  我方那个 handler 对令牌类问题一律返 1010、只有「用户行真的不存在」才返 1002
 *  (`wallet.ts` cgAuthenticate),所以**对方的 1002 基本不可能是我方回传的** ——
 *  绝大多数情况是**对方压根没拿到我方的身份应答**:回调地址没登记、登记的是旧地址、
 *  或网络到不了。所以文案要把人指向那里,而不是指向玩家。
 *
 *  ⚠️ **翻译之后仍然抛 `CgApiError`(带原码),不许退回裸 `Error`**(2026-09-11)。
 *  原来这里一律 `throw new Error(文案)` —— 而启动失败埋点(`launchFailureSpec`)只把
 *  `DomainError` 认作「供应商拒绝」,于是**每一次被翻译过的对方拒绝都记成 `unknown`**
 *  (本机三次 5000 全落 unknown 才发现);没翻译的码走 `throw e` 反而记对了。
 *  `test/launchRejectionReason.test.ts` 逐码喂真实路径钉住。 */
export async function cgLaunchPost(payload: Record<string, unknown>): Promise<{ gameUrl: string; session: string }> {
  try {
    return await cgPost<{ gameUrl: string; session: string }>('/provider/game/launch', payload);
  } catch (e) {
    const code = e instanceof CgApiError ? e.code : -1;
    // 服务端留一行带码的诊断:玩家看到的是下面那句短文案,排查要的是这一行。
    if (code > 0) console.error(`[cryptogame] launch 失败 code=${code} —— ${LAUNCH_DIAG[code] ?? '未登记的错误码,查对方 §6 码表'}`);
    if (code === 1007) throw new CgApiError(code, '该游戏尚未对我方开放(请联系供应商开通)');
    if (code === 1002) throw new CgApiError(code, '供应商未能识别该玩家(1002)—— 重进无效,请联系技术:多为我方回调地址未登记或不可达');
    if (code === 1010) throw new CgApiError(code, '游戏会话已失效,请重新进入游戏');
    if (code === 1011) throw new CgApiError(code, '该账户已被供应商冻结,请联系客服');
    if (code === 1009) throw new CgApiError(code, '我方出口地址不在供应商白名单内(1009),请联系技术');
    if (code === 1003 || code === 1004) throw new CgApiError(code, '与供应商的安全校验未通过(密钥或服务器时间),请联系技术');
    if (code === 5000) throw new CgApiError(code, '供应商暂时无法完成鉴权,请稍后再试');
    throw e;
  }
}

/** 排查用文案:只进服务端日志,不给玩家看。键即对方 §6 的错误码。 */
const LAUNCH_DIAG: Record<number, string> = {
  1002: '对方判「玩家不存在」。我方 authenticate 对令牌问题返 1010、只有用户行缺失才返 1002,'
    + '故此码多半是对方没拿到我方应答:先确认对方登记的 walletBaseUrl 是不是当前地址、我方端点公网可达',
  1003: '签名不匹配 —— 双方 secretKey 不一致,或 path/rawBody 口径不同',
  1004: '时间戳超 ±60s 或 nonce 重放 —— 先查我方服务器时钟',
  1007: '该 gameCode 未对本 operator 开放,或 gameCode 拼写不符',
  1009: '我方出口 IP 不在对方白名单 —— 我方云端出口不固定,已在 r17 函第 1 条追',
  1010: '我方铸的 launch 令牌被对方判失效(过期/已用)',
  1011: '对方侧账户冻结',
  // 勘误(2026-09-11):原写「对方系统繁忙,可重试」。对方这一码在 launch 上回的原文是「平台鉴权暂不可用」,
  // 本机实撞三次都是回调地址登记在别的环境 —— 重试一次都不会好,与 1002 同一个陷阱。
  5000: '对方回「平台鉴权暂不可用」= 对方在 launch 期间回调我方 authenticate 没换到身份,重试基本无效。'
    + '先确认对方给本 operator 登记的 walletBaseUrl 指向的就是当前环境(一个 operator 只登记一个地址;'
    + '登记在别的环境时,本环境铸的令牌拿去那边换必然失败 —— 判别:带签名调一次 launch,看本库 ProviderNonce 有没有新增);'
    + '再查我方 authenticate 端点公网可达、没报错。只有我方回调端点一时故障时重试才有用',
};

/** 对账拉取(CG-5 用):游标翻页原样透传。 */
export async function cgReconPost<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  return cgPost<T>(path, payload);
}
