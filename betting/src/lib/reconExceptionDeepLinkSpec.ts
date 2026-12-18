import { isRegisteredKind } from './reconExceptionSpec';

/**
 * **差错台深链** · 纯层(T11b,战役「对账优化」,台账 D-550 第 5 条)。无 IO、不带 `server-only`。
 *
 * 地址 `/admin/reconciliation/exceptions?dimension=<维度前缀>&kind=<细类>&window=<窗口日>`,三个参数都**可选**,
 * **只影响打开时的初始筛选**(不改差错台现有交互:改筛选、重置照旧)。拼地址的一半(法币渠道对账页三个页签
 * 「去差错台」)与读地址的一半(差错台 `page.tsx`)都走这里 —— 各写一份的话,改了参数名其中一边会静默失效
 * (链接照样能点,落地却是没筛过的全表)。
 *
 * 读的时候**逐个校验、认不出的丢掉**(不报错、不猜):维度只收 `D` + 两位数字,细类只收登记表里有的,
 * 窗口日只收 `YYYY-MM-DD`。三个都认不出 = `null`(差错台按原来的默认视图打开)。
 *
 * **`?id=<差错单 id>` 直达单张**(T15 第③段,余额调节页逐张链到这里):列表只筛这一张、首屏服务端直出、详情抽屉自动打开。
 * id 只收字母数字(cuid 形状),认不出同样丢掉;查不到(别的租户的 / 不存在的)列表为空,不报错、不透露那张单在不在。
 */

export const EXCEPTIONS_PAGE_PATH = '/admin/reconciliation/exceptions';

export interface ExceptionsDeepLink {
  dimension?: string;
  kind?: string;
  /** 窗口日 `YYYY-MM-DD`。 */
  window?: string;
  /** 差错单 id:直达单张。 */
  id?: string;
}

/** 深链解析出来、交给差错台做初始筛选的三格(字段名与列表接口的筛选参数一致)。 */
export interface ExceptionsInitialFilters {
  dimension?: string;
  kind?: string;
  windowDay?: string;
  /** 差错单 id(只筛这一张 + 打开详情)。 */
  id?: string;
}

/** 差错单 id 形状:cuid(字母数字,8–64 位)。只做形状校验,归属由列表的租户条件决定。 */
export const EXCEPTION_ID_RE = /^[A-Za-z0-9]{8,64}$/;

const DIMENSION_RE = /^D\d{2}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function exceptionsDeepLinkHref(p: ExceptionsDeepLink): string {
  const q = new URLSearchParams();
  if (p.dimension) q.set('dimension', p.dimension);
  if (p.kind) q.set('kind', p.kind);
  if (p.window) q.set('window', p.window);
  if (p.id) q.set('id', p.id);
  const s = q.toString();
  return s ? `${EXCEPTIONS_PAGE_PATH}?${s}` : EXCEPTIONS_PAGE_PATH;
}

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** 页面 `searchParams` → 初始筛选;一个都认不出 = `null`。 */
export function exceptionsDeepLinkFilters(sp: Record<string, string | string[] | undefined>): ExceptionsInitialFilters | null {
  const out: ExceptionsInitialFilters = {};
  const dimension = first(sp.dimension);
  const kind = first(sp.kind);
  const window = first(sp.window);
  const id = first(sp.id);
  if (dimension && DIMENSION_RE.test(dimension)) out.dimension = dimension;
  if (kind && isRegisteredKind(kind)) out.kind = kind;
  if (window && DAY_RE.test(window)) out.windowDay = window;
  if (id && EXCEPTION_ID_RE.test(id)) out.id = id;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 结论表一格「N 张 · 去差错台」的深链(法币 / 加密两个对账页同一份,页面与 E2E 都调它):带窗口日;这一格的未关闭单
 * 同属一个维度时带维度,再同属一个细类时带细类;跨维度时只带窗口日 —— 不替运营挑一个维度把另一半藏起来。
 * 一张都没有时带页签自己的维度(`fallbackDimension`),落地看到的是「这一天这一类已经没有未关闭的单」。
 */
export function openExceptionsDeepLink(
  windowDate: string, items: readonly { dimension: string; kind: string; count: number }[], fallbackDimension: string,
): string {
  const total = items.reduce((n, x) => n + x.count, 0);
  const dims = [...new Set(items.map((x) => x.dimension))];
  const kinds = [...new Set(items.map((x) => x.kind))];
  return exceptionsDeepLinkHref({
    dimension: dims.length === 1 ? dims[0] : total === 0 ? fallbackDimension : undefined,
    kind: dims.length === 1 && kinds.length === 1 ? kinds[0] : undefined,
    window: windowDate,
  });
}
