import { getCurrentUser } from '@/lib/auth';
import { MobileTabBarClient } from './MobileTabBarClient';

export async function MobileTabBar() {
  const user = await getCurrentUser();
  return <MobileTabBarClient loggedIn={!!user} />;
}
