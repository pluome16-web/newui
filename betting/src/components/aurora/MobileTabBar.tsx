import { getUserEvenIfSiteSuspended } from '@/lib/auth';
import { MobileTabBarClient } from './MobileTabBarClient';

export async function MobileTabBar() {
  const user = await getUserEvenIfSiteSuspended();
  return <MobileTabBarClient loggedIn={!!user} />;
}
