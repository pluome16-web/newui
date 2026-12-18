// 厂商横幅图的**尺寸口径**(2026-09-20 亚洲版首页;PO 定**只有租户后台能上传**,且**每个分类下各传各的**)。纯常量与类型,无 IO。
//
// ── 为什么单独一份 ──────────────────────────────────────────────────────────
// 与 `bannerSpec.ts` 是同一个先例:这几个数字有**两个消费方** —— 后台告诉运营「传多大的图」(租户后台的上传口)、
// 玩家端首页的厂商卡怎么裁。各写一遍的形态是运营按后台说的尺寸做图、玩家端按另一个比例裁,
// 图上的主体被裁掉一半,而两处代码单看都对。本文件会进客户端包(后台上传组件 + 首页卡),只许放常量。
//
// ── 一张图两端共用 ─────────────────────────────────────────────────────────
// 电脑横滑卡与手机竖列卡的宽高比不同(2.3:1 / 2.6:1),**运营只传一张**,由玩家端 `object-fit: cover` 裁。
// 所以建议尺寸按较窄的那个(2.3:1)给,并要求主体与图上的文字放在中间安全区(上下各留约 10%,手机上下会被裁掉约 5%)。
// 勘误(2026-09-20 PO 定):有租户图时站点**不再叠厂商名和款数**,图上要自带厂商名(原写「图上不要放厂商名,名字由站点叠加」)。

/**
 * 租户自传的厂商图:**分类 id → 厂商码 → 图 id**(2026-09-20 PO 定「每个分类下单独上传」)。
 * 同一家厂商出现在多个分类(如 JILI 既有电子又有捕鱼)时,各分类的图互不相干 —— 之前按厂商全局存,
 * 在一个分类传图会让其它分类的同一厂商跟着变,而那是运营没想要的。
 */
export type TenantVendorImageMap = Record<string, Record<string, string>>;

export const VENDOR_IMG_W = 900;
export const VENDOR_IMG_H = 390;
/** 后台上传的体积上限(KB)。游戏卡默认 500,厂商图是宽幅、放宽到 1MB(2026-09-20 PO 定,原 600KB)。 */
export const VENDOR_IMG_MAX_KB = 1024;

/** 电脑横滑卡的宽高比 / 手机竖列卡的宽高比(CSS `aspect-ratio` 值)。**从上面的数字与设计稿算出来,不许手写。** */
export const VENDOR_CARD_ASPECT_DESK = `${VENDOR_IMG_W} / ${VENDOR_IMG_H}`;
export const VENDOR_CARD_ASPECT_MOB = '2.6 / 1';

/** 后台上传处的建议尺寸文案。运营看到的字与玩家端的排版出自同一处。 */
export const VENDOR_IMG_HINT = `${VENDOR_IMG_W}×${VENDOR_IMG_H}`;

/** 后台缩略图按真实比例画。 */
export function vendorThumbSize(width: number): { width: number; height: number } {
  return { width, height: Math.round((width * VENDOR_IMG_H) / VENDOR_IMG_W) };
}
