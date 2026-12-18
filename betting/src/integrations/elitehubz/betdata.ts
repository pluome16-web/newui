import 'server-only';
import { ehSortedQuery, ehSign } from './spec';
import { EH_UA, EhApiError, ehApiUrl, ehSiteCode, ehApiKey, ehConfigured } from './client';
import { ensureProviderIntegration, providerConfigValue } from '@/lib/providerIntegration';
import { ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { noteClockSkew } from '@/lib/elitehubzClockSkew';
import { ehBetdataWindow } from '@/lib/elitehubzBetdataSpec';

// EliteHubz **Bet Data(注单报表)出站客户端**(T12,PRD `2026-09-05-elitehubz-production-readiness.md` §3.7 B1)。
//
// 与 `client.ts` 的 `ehCall` 是同一套协议(X-Sign / X-Ts / User-Agent / JSON 信封),
// **唯一的差别是基地址** —— 见下面 `betdataBase()`。之所以另起一个文件而不是给 `ehCall`
// 加一个参数:那个函数是玩法侧(目录 / 启动)的热路径,而这里是结清侧、每天跑一次,
// 两边的失败处置完全不同(那边要让玩家看到「打不开」,这边要让运维看到「哪个地址不对」)。
//
// ── 基地址:我方**没有**对方文档里的 `{Platform API URL}`(2026-09-06 派单取证)──────
// 对方文档把 `/api/sm/services/*`(目录、启动)标为 `{Provider API URL}`,把 Bet Data
// 标为 `{Platform API URL}`;而开户材料的 Initialization 只给了前者。两者可能同主机也可能不是,
// 无从判断 —— 所以**不猜、不硬编码**:后台加了选填的「报表接口地址」(`platformApiUrl`),
// 留空回落「接口地址」(`apiUrl`)。
//
// **失败消息必须说出这次用的是哪个基地址、来自哪个字段**。不写的话,拉不到时的表现是
// 「注单一条不涨,原因不明」,而真正的原因可能只是这一项没填 —— 排查方向会先指向签名、
// 站点码、对方接口,把最便宜的那个答案排到最后。

/** 这一次出站用的基地址,以及它来自哪个配置字段(两者一起返回 —— 错误消息要同时说出来)。 */
export interface BetdataBase {
  url: string;
  field: 'platformApiUrl' | 'apiUrl';
}

/**
 * Bet Data 的基地址。配了「报表接口地址」用它,留空回落「接口地址」。
 *
 * **不做任何猜测性拼接**(不给 apiUrl 换子域、不加 `/platform` 之类的前缀)——
 * 猜出来的地址打不通时的错误与「没配」长得一模一样,而猜对了反而会掩盖「这一项该配」。
 */
export function betdataBase(): BetdataBase {
  const platform = providerConfigValue(ELITEHUBZ_PROVIDER, 'platformApiUrl').trim().replace(/\/$/, '');
  if (platform) return { url: platform, field: 'platformApiUrl' };
  return { url: ehApiUrl(), field: 'apiUrl' };
}

/** 给错误消息用的一句话:这次打的是哪个地址、它来自后台哪一格。 */
export function baseHint(base: BetdataBase): string {
  const label = base.field === 'platformApiUrl' ? '「报表接口地址」' : '「接口地址」(未配报表接口地址,已回落)';
  return `本次基地址 ${base.url || '<空>'},来自平台后台「游戏供应商」→ EliteHubz 的${label}`;
}

/** 对方 Bet Data 里**局内一笔**交易。全部按可空处理 —— 我方手上没有对方的响应样例,只有字段名。 */
export interface EhBetTxn {
  TransactionId?: string;
  /** 与无缝钱包同一张 Type 表(1=Bet · 2=Win · 3=Resettle · 5/6=Complete · 7=Gift)。 */
  Type?: number | string;
  Amount?: string | number;
  Date?: string;
  Refund?: boolean;
  Resettle?: boolean;
  Freespin?: boolean;
}

/** 对方 Bet Data 里**一局**。字段名取自对方文档 v1.19.4「Bet Data」章。 */
export interface EhBetRound {
  GameRoundId?: string;
  PlayerCode?: string;
  GameCode?: string;
  /** Ongoing / Complete / Cancel。 */
  Status?: string;
  Date?: string;
  SettleDate?: string;
  Bet?: string | number;
  Win?: string | number;
  JackpotWin?: string | number;
  Gift?: string | number;
  Complete?: boolean;
  Transactions?: EhBetTxn[];
}

interface EhEnvelope<T> { Code: number; Message: string; Value: T }
interface BetdataPage { Data?: EhBetRound[]; TotalCount?: number }

/** 一页最多几条(对方默认 5000)。 */
export const BETDATA_PAGE_SIZE = 5000;
/**
 * 翻页护栏。与 `ehFetchAllGames` 的 20 页同一个理由:对方 `TotalCount` 异常时不能把我方打穿。
 * 5000 × 40 = 20 万局/天 —— 真到这个量级,该改的是拉取策略,不是悄悄把上限调大。
 */
export const BETDATA_MAX_PAGES = 40;

/**
 * GMT+0 自然日 `yyyy-MM-dd`(对方 `StartDate` / `EndDate` 的口径,P-11)。
 *
 * **实现已搬到 `./spec`**(2026-09-06,T07):无锚入账的日累计要用同一把尺子,
 * 而那条判定是纯函数、必须能被单测 import,本文件顶着 `server-only` 的引用链。
 * 这里原样再导出,既有引用点(`elitehubzOrders` / `elitehubzReconcile`)一个字不用改。
 */
export { ehDateKeyUtc } from './spec';

async function betdataCall(base: BetdataBase, siteCode: string, payload: Record<string, unknown>): Promise<BetdataPage> {
  const ts = Date.now().toString();
  const sig = ehSign(ehSortedQuery(payload), ts, ehApiKey());
  let res: Response;
  try {
    res = await fetch(`${base.url}/api/rp/reports/${encodeURIComponent(siteCode)}/betdata`, {
      method: 'POST',
      headers: {
        'X-Sign': sig, 'X-Ts': ts,
        'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': EH_UA,
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
  } catch (e) {
    // 连不上(DNS / 拒连 / 超时)**正是基地址填错时最常见的形态** —— 这一条尤其要带上地址。
    throw new EhApiError(-1, `elitehubz Bet Data 请求发不出去:${e instanceof Error ? e.message : String(e)}。${baseHint(base)}`);
  }
  // 时钟偏差量测(T10,P-7):与 `client.ehCall` 同一处理,理由见那里。
  // **在解析信封之前** —— 对方回 500 / HTML 时下面就抛了,而那些响应同样带 Date 头。
  await noteClockSkew(res.headers.get('date'), '出站 拉注单 betdata');
  const text = await res.text();
  let parsed: EhEnvelope<BetdataPage>;
  try {
    parsed = JSON.parse(text) as EhEnvelope<BetdataPage>;
  } catch {
    // 打到了一个存在但不是这个接口的主机时,回来的往往是 HTML 首页或 404 页 —— 同样带上地址
    throw new EhApiError(-1, `elitehubz Bet Data 非 JSON 响应 (HTTP ${res.status}): ${text.slice(0, 120) || '<空>'}。${baseHint(base)}`, res.status);
  }
  if (parsed.Code !== 0) throw new EhApiError(parsed.Code, `${parsed.Message || `错误码 ${parsed.Code}`}。${baseHint(base)}`, res.status);
  return parsed.Value ?? {};
}

export interface BetdataFetch {
  rounds: EhBetRound[];
  pages: number;
  /** 对方声称的总数(最后一页的 `TotalCount`);对不上时由调用方计入 summary。 */
  totalCount: number | null;
  base: BetdataBase;
}

/**
 * 拉一个 GMT+0 日期区间的注单(含首尾),翻页到 `TotalCount` 取完。
 *
 * `startDate` / `endDate` 是 `yyyy-MM-dd`;发给对方时经 `ehBetdataWindow` 换成
 * 「首日 00:00:00.000+00:00 到尾日次日 00:00:00.000+00:00」(T02 · D-259 K-06,对方文档要带时区的时刻)。
 * ⚠️ 请求体里的 `SiteCode` 与文档不符(站点码只在 URL 上),**本单未改,待联调确认**(K-18)。
 * 翻页上限命中即**抛错**,不静默返回半份 ——
 * 半份数据会让 T13 的勾对把「我方有对方没有」报满一屏,而真正的原因是这里被截断了。
 */
export async function ehFetchBetData(startDate: string, endDate: string): Promise<BetdataFetch> {
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER); // 快照就位,下面几个同步取值才可信(裁决 D-07)
  const base = betdataBase();
  if (!ehConfigured()) {
    throw new EhApiError(-1, `EliteHubz 尚未接入 —— 平台后台「游戏供应商」→ EliteHubz 的必填项未配齐。${baseHint(base)}`);
  }
  const siteCode = ehSiteCode();
  const rounds: EhBetRound[] = [];
  let totalCount: number | null = null;
  const window = ehBetdataWindow(startDate, endDate);
  for (let page = 1; page <= BETDATA_MAX_PAGES; page++) {
    const v = await betdataCall(base, siteCode, {
      SiteCode: siteCode, ...window, PageNo: page, PageSize: BETDATA_PAGE_SIZE,
    });
    const data = v.Data ?? [];
    if (typeof v.TotalCount === 'number') totalCount = v.TotalCount;
    rounds.push(...data);
    if (!data.length) return { rounds, pages: page, totalCount, base };
    if (totalCount !== null && rounds.length >= totalCount) return { rounds, pages: page, totalCount, base };
  }
  throw new EhApiError(
    -1,
    `elitehubz Bet Data 翻页超过 ${BETDATA_MAX_PAGES} 页(${startDate}~${endDate},已取 ${rounds.length} 条,对方称共 ${totalCount ?? '未知'} 条)`
      + ` —— 疑似对方 TotalCount 异常;拉取已中止,这一天的注单没有落库。${baseHint(base)}`,
  );
}
