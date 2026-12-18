import type { ReactNode } from 'react';
import {
  AppstoreOutlined, LiveIcon, SlotIcon, FishIcon, CardIcon, BallIcon, BoltIcon, SportsIcon, TrendIcon, HotIcon, ClockIcon,
} from '@/components/ui/icons';

// 手机分类竖条的图标(PO 2026-09-20:上面图标、下面分类名,与原型一致)。**首页楼层竖条与游戏厅左竖条共用这一份**
// (原在 `components/home/HomeFloorIcon`,游戏厅也要之后搬到这里 —— 两条竖条各画一套图标,换一个分类图标就要改两处)。
// 键 = 楼层的 `iconKey`:内置分类的稳定 key + 两个虚拟楼层(`hot` / `recent`)。**这里只认「键」,不认任何分类名** ——
// 运营自建的分类没有 key,落到通用图标(`AppstoreOutlined`);内置分类被改名后仍然是同一个 key,图标不受影响。
const ICONS: Record<string, ReactNode> = {
  hot: <HotIcon />, recent: <ClockIcon />,
  live: <LiveIcon />, egame: <SlotIcon />, boardcard: <CardIcon />, fishing: <FishIcon />,
  lottery: <BallIcon />, sports: <SportsIcon />, cryptoindex: <TrendIcon />, inhouse: <BoltIcon />,
};

export function FloorIcon({ iconKey }: { iconKey: string | null }) {
  return <>{(iconKey && ICONS[iconKey]) || <AppstoreOutlined />}</>;
}
