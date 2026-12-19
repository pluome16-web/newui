// 大厅翻页 / 搜索 / 厂商筛选的取数(P3;T02c 起请求本身收进 `src/lib/v2/api.ts` 的 `v2GamesBrowse`)。
// 本文件只把接口条目收成大厅页的形状(`toLobbyGame`),结果约定 `V2Result` 与失败话术照 api.ts,**不重试**。

import { v2GamesBrowse, type V2BrowseQuery, type V2Result } from '@/lib/v2/api';

/** 大厅页用到的游戏字段(服务端首屏与接口结果都收成这个形状)。 */
export type V2LobbyGame = {
  code: string;
  name: string;
  href: string;
  imageUrl: string | null;
  pcImageUrl: string | null;
  /** 没封面图时画在渐变上的那个字形(目录给的 `emoji`,旧大厅手机卡同一个)。 */
  emoji: string | null;
  maskLabel: string | null;
  categoryId: string | null;
  categoryLabel: string | null;
};

export type V2BrowsePage = { items: V2LobbyGame[]; total: number; nextOffset: number | null };

type RawGame = {
  code: string; name: string; href: string;
  imageUrl?: string | null; pcImageUrl?: string | null; emoji?: string | null; maskLabel?: string | null;
  categoryId?: string | null; categoryLabel?: string | null;
};

export function toLobbyGame(g: RawGame): V2LobbyGame {
  return {
    code: g.code,
    name: g.name,
    href: g.href,
    imageUrl: g.imageUrl ?? null,
    pcImageUrl: g.pcImageUrl ?? null,
    emoji: g.emoji ?? null,
    maskLabel: g.maskLabel ?? null,
    categoryId: g.categoryId ?? null,
    categoryLabel: g.categoryLabel ?? null,
  };
}

export async function v2Browse(p: V2BrowseQuery): Promise<V2Result<V2BrowsePage>> {
  const r = await v2GamesBrowse(p);
  if (!r.ok) return r;
  const d = r.data;
  return { ok: true, data: { items: ((d.items ?? []) as RawGame[]).map(toLobbyGame), total: d.total ?? 0, nextOffset: d.nextOffset ?? null } };
}
