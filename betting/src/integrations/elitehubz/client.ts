import 'server-only';
import { DomainError } from '@/lib/domainError';
import { ehSortedQuery, ehSign, ehLangOf, ehPlatformOf } from './spec';
import { getProviderGame, mintLaunchToken, ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { ensureProviderIntegration, providerConfigValue, providerConfigured } from '@/lib/providerIntegration';
import { ehDemoStateNow } from '@/lib/ehDemo';
import { noteClockSkew } from '@/lib/elitehubzClockSkew';
import { cachedTenantByHost } from '@/lib/tenantCache';
import { launchHostnameOf, providerBackUrl } from '@/lib/launchBackUrlSpec';
import type { GameAggregator, GameSummary, LaunchArgs } from '@/integrations/gameAggregator';

// EliteHubz 出站客户端(我方 → 对方)。协议口径在 ./spec.ts;这里只做接线。
//
// 三条实测得来的硬约束(2026-08-17 staging):
// ① **必须带常规 User-Agent** —— 不带会被对方 Cloudflare 以 403/error 1010 拦下,
//    请求根本到不了对方应用,而对方日志里什么都没有。服务端 fetch 默认 UA 就是会中招的那种。
// ② 时间戳窗口 ±120s:X-Ts 用发起时刻,重试不复用旧签名。
// ③ 错误码 907 的 Message 恒为空(签名错/站点错/时戳过期同码),排障先查这三样。

export const EH_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

// ── 取值来源(2026-09-04,供应商接入面 task-03)────────────────────────────
// 五个连接参数全部来自平台后台「游戏供应商」的配置(`providerIntegration` 的进程内快照),**不再读 env**。
// 取值是同步的;快照缺失(进程刚起)时一律空串、`ehConfigured()` 为 false(fail-closed)。
// 所以每个异步入口(钱包回调路由 / `ehCall` / `launchUrl` / 目录同步)必须先
// `await ensureProviderIntegration(ELITEHUBZ_PROVIDER)`(裁决 D-07)。
// `ELITEHUBZ_DEMO` 不在此列 —— 那是服务器级试玩**总闸**,不是凭据。它与后台开关合并后的判定在
// `lib/ehDemoSpec.ehDemoState`,这里经 `ehDemoStateNow()` 取最终值(task-07)。
export function ehApiUrl(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'apiUrl').replace(/\/$/, ''); }
export function ehSiteCode(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'siteCode'); }
export function ehApiKey(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'apiKey'); }
/**
 * **副签名密钥**(T10,PRD §3.5)。换钥过渡期用:新旧两把同时有效,双方不必同秒切。
 *
 * 两条硬口径,守卫各钉一条:
 * ① **只给入站验签用**(路由 `ehVerifySign` 的第二把)。出站签名(`ehCall` / `betdataCall` /
 *    拨测 / 回调响应的 X-Sign)**一律只用主密钥** —— 出站有两把就等于「这次用哪一把」变成了
 *    一个没人答得上来的问题,而对方那边只认一把,错的那一半表现是**间歇性 907**(最难查的形态)。
 * ② **留空 = 没有副密钥**,不是「回落主密钥」:回落的话「副密钥配没配」这个问题永远答「配了」,
 *    换钥流程第四步「清副」就再也验不出来。
 */
export function ehApiKeySecondary(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'apiKeySecondary'); }
/** 币种是配置项:staging=MYR、生产=USD,代码路径一致 —— **不许在本目录写死币种字面量**(守卫钉着)。 */
export function ehCurrency(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'currency'); }

/**
 * 游戏站域名。**对方 `/start` 返回的是相对路径**(实测 `"/aviator?currency=MYR&..."`),
 * 而文档 §2.1 写的是 "Game launch URL" —— 直接塞进 iframe 会按我方域名解析成
 * `https://<我方站点>/aviator` 而 404,表现为「点了游戏白屏」且我方零报错。
 * 对方开户邮件**没有给这个域名**(只给了 API URL 与 BO URL),值从 staging 实测确认。
 * 留空 = 不拼前缀(对方哪天改成返回绝对地址时,这里不会画蛇添足)。
 */
export function ehGameHost(): string { return providerConfigValue(ELITEHUBZ_PROVIDER, 'gameHost').replace(/\/$/, ''); }

/** 四个必填项(接口地址 / 站点码 / 签名密钥 / 结算币种)齐且读得出来。判定来自取值层,不在这里再拼一遍。 */
export function ehConfigured(): boolean {
  return providerConfigured(ELITEHUBZ_PROVIDER);
}

export class EhApiError extends DomainError {
  constructor(public code: number, message: string, public http?: number) {
    super(message || `elitehubz 错误码 ${code}`);
  }
}

interface EhEnvelope<T> { Code: number; Message: string; Value: T }

async function ehCall<T>(method: 'GET' | 'POST', path: string, payload: Record<string, unknown>): Promise<T> {
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER); // 快照就位,下面 ehApiKey()/ehApiUrl() 的同步取值才可信(D-07)
  if (!ehConfigured()) throw new EhApiError(-1, 'EliteHubz 尚未接入 —— 平台后台「游戏供应商」→ EliteHubz 的必填项未配齐');
  const ts = Date.now().toString();
  const sig = ehSign(ehSortedQuery(payload), ts, ehApiKey());
  const isGet = method === 'GET';
  const qs = isGet
    ? '?' + Object.entries(payload).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : '';
  const res = await fetch(`${ehApiUrl()}${path}${qs}`, {
    method,
    headers: {
      'X-Sign': sig,
      'X-Ts': ts,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': EH_UA,
    },
    body: isGet ? undefined : JSON.stringify(payload),
    cache: 'no-store',
  });
  // 时钟偏差量测(T10,P-7):对方响应头的 `Date` 是我方唯一拿得到的对方时钟读数。
  // **排在解析信封之前** —— 对方回 500 / 非 JSON 时下面就抛了,而那些响应同样带 Date 头;
  // 「对方在报错」与「两边时钟差了三分钟」恰恰是同一批故障最需要分开的两件事。
  // 绝不抛回这里(见 `elitehubzClockSkew.ts` 口径 ①):量不到偏差不该让目录同步或玩家启动失败。
  await noteClockSkew(res.headers.get('date'), `出站 ${method} ${path}`);
  const text = await res.text();
  let parsed: EhEnvelope<T>;
  try {
    parsed = JSON.parse(text) as EhEnvelope<T>;
  } catch {
    // 空 500(已实测,清单 9)或 Cloudflare 的纯文本拦截页 —— 都不是 JSON 信封
    throw new EhApiError(-1, `elitehubz 非 JSON 响应 (HTTP ${res.status}): ${text.slice(0, 120) || '<空>'}`, res.status);
  }
  if (parsed.Code !== 0) throw new EhApiError(parsed.Code, parsed.Message, res.status);
  return parsed.Value;
}

// ── 目录 ─────────────────────────────────────────────────────────────────────

export interface EhRawGame {
  ProviderName: string;
  ProviderCode: string;
  Name: string;
  Code: string;
  Type: number;
  Category: number;
  Thumbnails?: Array<{ Language: string; ImagePath?: string }>;
}

/**
 * 拉**厂牌清单**(`allproviders`,2026-09-05 T15)。每家带 `SupportedCurrencies` ——
 * 上架的币种闸就吃这份数据(判定在 `lib/providerVendorSpec.ts`,解析在 `./vendors.ts`)。
 *
 * **GET + 只带 SiteCode**,与目录那条 POST 不同(对方文档 §1.3)。
 * 返回值原样递出去(`unknown`):这个接口的信封形状我方没有文档、只有一次人读的样本,
 * 由 `ehVendorRows` 去接住数组 / `{Providers}` / `{Data}` 三种形状 ——
 * 在这里就断言成某一种的话,对方给了另一种就是**运行时抛错**,
 * 而这条调用是挂在目录同步上的顺带动作,抛错会把主任务一起带倒。
 */
export async function ehFetchAllProviders(): Promise<unknown> {
  return ehCall<unknown>('GET', '/api/sm/services/allproviders', { SiteCode: ehSiteCode() });
}

/** 拉全量目录(1000/页翻到 Total;上限 20 页防对方计数异常时打穿)。 */
export async function ehFetchAllGames(): Promise<EhRawGame[]> {
  const all: EhRawGame[] = [];
  for (let page = 1; page <= 20; page++) {
    const v = await ehCall<{ Total: number; Games: EhRawGame[] }>('POST', '/api/sm/services/games', {
      SiteCode: ehSiteCode(), PageNo: page, PageSize: 1000,
    });
    all.push(...(v.Games ?? []));
    if (!v.Games?.length || all.length >= v.Total) break;
  }
  return all;
}

// ── 启动 ─────────────────────────────────────────────────────────────────────

export class EliteHubzAggregator implements GameAggregator {
  name = ELITEHUBZ_PROVIDER;

  async listGames(): Promise<GameSummary[]> {
    // 目录以本地 ProviderGame 为准(定时同步),与 cryptogame 同形态。
    return [];
  }

  /** 铸 token → 调对方 /start → 对方回调 /auth 换身份 → 返回启动地址。 */
  async launchUrl(args: LaunchArgs): Promise<string> {
    await ensureProviderIntegration(ELITEHUBZ_PROVIDER); // ehCurrency()/ehSiteCode() 在 ehCall 之前就被同步取用(D-07)
    const game = await getProviderGame(args.gameCode);
    if (!game || game.provider !== ELITEHUBZ_PROVIDER) throw new Error('游戏不存在');
    // AuthToken 上限 20 位字母数字(对方硬约束)—— 10 字节 hex 恰 20 位
    // 走哪条通道由判定层给(总闸 `ELITEHUBZ_DEMO=1` + 后台开关);试玩 = 对方 Demo 通道,
    // **不经无缝钱包、不产生任何账本流水**。玩家启动页与服务状况页读的是同一个函数(task-07)。
    const demo = (await ehDemoStateNow()).effective;
    // 返回地址用玩家当下所在的品牌域名(D-251,盘点 #21)。Host 头玩家可控,
    // 所以先查它在 `TenantDomain` 里归谁,判定交 `providerBackUrl`:不属于本租户 / 形状不对 → 回落 APP_URL。
    const reqHostname = launchHostnameOf(args.requestOrigin?.host);
    const hostOwner = reqHostname ? await cachedTenantByHost(reqHostname) : null;
    const token = await mintLaunchToken({
      provider: ELITEHUBZ_PROVIDER,
      tenantId: args.tenantId,
      userId: args.userId,
      gameCode: args.gameCode,
      currency: ehCurrency(),
      tokenBytes: 10,
      // 启动这一刻的来源与端类型(PRD §3.2)。设备直接用已有的 `platform`,不另判一次 ——
      // 判端类型的唯一实现是 `uaPlatform`,这里再判一遍就是第二套口径。
      launchIp: args.clientIp ?? null,
      // 存**人话那一行**(型号 · 系统 · 浏览器),不是 web/mobile 两档 ——
      // 后者是发给供应商决定渲染的值,拿它当「设备」显示,运营只看得到「web」。
      // 取不到就回落 platform,至少不是空(2026-09-14)。
      launchDevice: args.deviceLabel ?? args.platform ?? null,
    });
    const url = await ehStartPost({
      SiteCode: ehSiteCode(),
      GameCode: game.externalCode,
      AuthToken: token,
      Platform: ehPlatformOf(args.platform),
      Demo: demo,
      Lang: ehLangOf(args.language),
      BackUrl: providerBackUrl({
        reqHost: args.requestOrigin?.host,
        forwardedProto: args.requestOrigin?.proto,
        hostOwnerTenantId: hostOwner?.id ?? null,
        tenantId: args.tenantId,
        appUrl: process.env.APP_URL,
        path: '/games',
      }),
      Orientation: 1,
    });
    if (!url) throw new Error('供应商未返回启动地址');
    // 相对路径要拼上游戏站域名(见 ehGameHost() 注释)。已是绝对地址则原样返回 ——
    // 判据用 `startsWith('/')` 而不是「有没有 http」:协议相对地址(`//host/x`)也是绝对的。
    if (url.startsWith('/')) {
      const host = ehGameHost();
      if (!host) throw new Error('供应商返回相对地址,但平台后台「游戏供应商」→ EliteHubz 未配置「游戏站域名」');
      return `${host}${url}`;
    }
    return url;
  }
}

/**
 * 调对方 `/start`,把对方错误码翻成运营看得懂的原因。905 的 Message 很清楚(未开通/无此游戏),
 * 原样透传;907 恒空,给出排障方向。
 *
 * ⚠️ **翻译之后仍然抛 `EhApiError`(带原码),不许退回裸 `Error`**(2026-09-11,与 cryptogame
 * `cgLaunchPost` 同批数同类):启动失败埋点只把 `DomainError` 认作「供应商拒绝」,
 * 裸 `Error` 会让每一次 907 都记成 `unknown`。`test/launchRejectionReason.test.ts` 喂真实路径钉住。
 */
export async function ehStartPost(payload: Record<string, unknown>): Promise<string> {
  try {
    return await ehCall<string>('POST', '/api/sm/services/start', payload);
  } catch (e) {
    if (e instanceof EhApiError && e.code === 907) {
      throw new EhApiError(907, '供应商拒绝了请求(签名/站点/时间戳三者之一,对方不区分)', e.http);
    }
    throw e;
  }
}
