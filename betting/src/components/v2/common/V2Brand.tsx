'use client';

import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';

/**
 * /v2 的本租户品牌(T09a,走查第 10 条:设计稿那家的 logo 外泄到所有租户)。
 *
 * 取数在服务端布局(`src/app/v2/layout.tsx`):品牌名 `tenantBrandName`、两张 logo `tenantLogoUrls`,
 * 与旧站根布局 / 顶栏同一取法;租户**只认 Host**(`resolveTenant`),不信传参。这里只管往下传与画。
 *
 * **画法只有这一份(`V2Logo`)**,/v2 四处 logo 位(宽屏顶栏 · 宽屏登录弹窗头 · 手机首页顶栏 · 手机登录卡头)都用它:
 * 1. 配了宽版 logo → 画宽版(四处位置都是设计稿宽 logo 的形状,约 5:1);
 * 2. 只配了方版 → 方版 + 品牌名文字(旧站手机顶栏的画法);
 * 3. 都没配 → 只画品牌名文字(旧站「没配 logo 显示品牌名」)。
 * `alt` 一律是品牌名;方版后面紧跟品牌名文字时方版 `alt=""`(免得读屏读两遍)。
 */
export type V2Brand = {
  /** 品牌名(`tenantBrandName`:后台配的品牌名 → 租户名 → 兜底)。 */
  name: string;
  /** 宽版 logo 地址(`tenantLogoUrls().wide`);null = 没配。 */
  wide: string | null;
  /** 方版 logo 地址(`tenantLogoUrls().mark`);null = 没配。 */
  mark: string | null;
};

const BrandContext = createContext<V2Brand | null>(null);

export function V2BrandProvider({ brand, children }: { brand: V2Brand; children?: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

/** 外壳之外(没有 Provider)拿到 null —— 调用方据此什么都不画,不画一个别家的兜底。 */
export function useV2Brand(): V2Brand | null {
  return useContext(BrandContext);
}

/** logo 位的内容(三种画法见文件头)。`className` 给位置自己的盒子类(如手机顶栏的 `f10`)。 */
export function V2Logo({ className }: { className?: string }) {
  const brand = useV2Brand();
  if (!brand) return null;
  const box = className ? `${className} w2-brand` : 'w2-brand';
  if (brand.wide) {
    return (
      <span className={box} data-brand="wide">
        <img draggable={false} className="w2-brand-img" src={brand.wide} alt={brand.name} />
      </span>
    );
  }
  return (
    <span className={box} data-brand={brand.mark ? 'mark' : 'text'}>
      {brand.mark ? <img draggable={false} className="w2-brand-mark" src={brand.mark} alt="" /> : null}
      <span className="w2-brand-name">{brand.name}</span>
    </span>
  );
}
