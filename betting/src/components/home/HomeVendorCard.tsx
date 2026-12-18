import Link from 'next/link';
import type { HomeVendorCard as VendorCardData } from '@/lib/homePageSpec';
import { VENDOR_CARD_ASPECT_DESK, VENDOR_CARD_ASPECT_MOB } from '@/lib/vendorImageSpec';

/**
 * 厂商宽幅卡(首页楼层)。**点进去是 `/games/provider/<厂商>`** —— 2026-09-20 PRD 推翻了 2026-08-17
 * 「厂商厅全站零入口」那条:厂商厅从此有且只有这一处站内入口(游戏厅左树 / 顶栏品类段仍没有,见 `test/gameHall.test.ts`)。
 *
 * 底图两级:**租户自传的厂商图**(服务端解析成 `heroImageId`;PO 定平台后台不支持上传,所以只有租户这一档)优先;
 * **没传图用厂商自带的内置封面**(渐变 + 大号图案,`vendor.art`)—— 与游戏卡的封面是同一种东西:内容,**不跟主题色走**
 * (PO 2026-09-20:此前兜底是主题渐变,满屏主题色不好看)。漏传一家不会在首页开一个洞,也不会长得千篇一律。
 * **有租户图时直接展示图,不叠厂商名和款数、不叠暗色遮罩**(PO 2026-09-20 定;勘误:此前是「图上不放厂商名,名字由这里叠加」)——
 * 厂商名要不要出现、写在哪,由运营做图时自己定(后台上传处的提示同步改成「图上自带厂商名」)。**没图的内置封面仍叠名字与款数**。
 * 无障碍:图片给 `alt`、整张卡给 `aria-label`(名字 + 款数),读屏用户不因为图上没有文字而丢信息。
 * 宽高比来自 `vendorImageSpec`(运营传多大的图与玩家端怎么裁只有一份数字),手机竖列略扁(`col`)。
 * 封面色值来自厂商注册表(`providers.ts`),经数据传进来 —— 首页这条链上不写任何字面色值。
 */
export function HomeVendorCard({ vendor, col }: { vendor: VendorCardData; col?: boolean }) {
  const img = vendor.heroImageId ? `/api/games/image/${vendor.heroImageId}` : null;
  return (
    <Link
      href={`/games/provider/${encodeURIComponent(vendor.id)}`}
      className="au-vend"
      // `raw` = 直接展示租户图(不叠遮罩不叠字);`false` = 内置封面(叠名字 + 款数)
      data-img={img ? 'raw' : 'false'}
      aria-label={`${vendor.label},${vendor.count} 款`}
      style={{
        aspectRatio: col ? VENDOR_CARD_ASPECT_MOB : VENDOR_CARD_ASPECT_DESK,
        ...(img ? null : { background: `linear-gradient(120deg, ${vendor.art.from}, ${vendor.art.to})` }),
      }}
    >
      {img ? (
        <img src={img} alt={vendor.label} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <>
          <span aria-hidden className="au-vend-art">{vendor.art.glyph}</span>
          <span className="au-vend-nm">{vendor.label}</span>
          <span className="au-vend-c">{vendor.count} 款 ›</span>
        </>
      )}
    </Link>
  );
}
