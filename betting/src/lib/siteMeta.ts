/**
 * 玩家端页面标题与描述的**唯一口径**(纯函数,无 IO,可单测)。
 *
 * ── 这不是「文案没翻译」,是白标漏了品牌 ──────────────────────────────────
 * 本平台是白标:每个租户有自己的品牌、自己的域名,玩家不该知道背后是谁在供货。
 * 而根布局的 metadata 一直是**静态常量**,于是**所有**租户的浏览器标签页、
 * 书签、搜索结果、分享卡片,统一显示「博彩 SaaS 平台」。
 * 描述那一行更重 ——「多租户加密货币博彩平台」直接把「这是个多租户 SaaS」
 * 告诉了玩家和搜索引擎。
 *
 * 顶栏、页脚、登录提醒邮件的署名早就在读 `tenantBrandName` 了,**只有标题这一处没跟上**。
 * 典型的「少了一个分支」:每一处单看都写得对,错在还有一处没接 ——
 * 不报错、不缺数据、typecheck 也看不见(压根没有这个 prop),
 * 只有真的打开浏览器看标签页才发现。
 *
 * ── 为什么标语写死在这里,而不做成租户可配 ────────────────────────────────
 * 「SEO 字段按租户可配」是 roadmap 里单独一项:它需要后台编辑入口,
 * 而只加字段不加入口就是假配置面(字段在、开关在、没人能改)。
 * 本次只解决「平台名泄露给玩家」这一个缺陷,标语走一句与品牌无关的通用描述。
 */

/** 与具体品牌无关的一句站点描述。不含「SaaS」「多租户」这类供货方信息。 */
export const PLAYER_SITE_TAGLINE = '可证明公平的加密货币娱乐平台';

/** 兜底品牌名。正常路径由 `tenantBrandName` 提供,这里只防它给了空串。 */
const FALLBACK_BRAND = '娱乐平台';

export interface SiteMeta {
  title: string;
  description: string;
}

/**
 * 玩家端的 `<title>` 与 `<meta description>`。
 *
 * 标题就是品牌名本身 —— 标签页宽度有限,加后缀只会把品牌挤没。
 */
export function playerSiteMeta(brandName: string): SiteMeta {
  const brand = brandName.trim() || FALLBACK_BRAND;
  return { title: brand, description: `${brand} · ${PLAYER_SITE_TAGLINE}` };
}
