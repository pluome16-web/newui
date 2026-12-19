// `GET /api/games/browse` 的浏览器侧包装(P3)。`src/lib/v2/api.ts` 没包这一个接口(data-map §2.4),
// 按它的结果约定 `V2Result` 写在页面目录里;收进 `api.ts` 由补丁单做(回报里点名)。
// 只用 `fetch`,不引服务端层;失败原样透出接口的话,网络断了给统一话术,**不重试**。

import { V2_NETWORK_ERROR, type V2Result } from '@/lib/v2/api';
import { v2BrowseUrl } from './hallMap';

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

export async function v2Browse(p: Parameters<typeof v2BrowseUrl>[0]): Promise<V2Result<V2BrowsePage>> {
  let res: Response;
  try {
    res = await fetch(v2BrowseUrl(p), { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  } catch {
    return { ok: false, status: 0, message: V2_NETWORK_ERROR };
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const rec = json && typeof json === 'object' ? (json as Record<string, unknown>) : null;
  if (res.ok && rec && rec.ok === true && rec.data && typeof rec.data === 'object') {
    const d = rec.data as { items?: RawGame[]; total?: number; nextOffset?: number | null };
    return { ok: true, data: { items: (d.items ?? []).map(toLobbyGame), total: d.total ?? 0, nextOffset: d.nextOffset ?? null } };
  }
  const message = rec && typeof rec.error === 'string' && rec.error ? rec.error : V2_NETWORK_ERROR;
  return { ok: false, status: res.status, message };
}
