import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../gate';
import { v2GamesIndexHref } from '@/components/v2/pages/games/hallMap';

// `/v2/games` 本身没有画面:去设计稿分类顺序的第一个分类(`V2_GAME_CATEGORIES[0]` = 彩票)。
export default async function V2GamesIndex() {
  await requirePlayerUiV2();
  redirect(v2GamesIndexHref());
}
