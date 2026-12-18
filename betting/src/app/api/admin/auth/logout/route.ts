import { destroyAdminSession } from '@/lib/adminSession';
import { jsonOk, handleError } from '@/lib/api';

export async function POST() {
  try {
    await destroyAdminSession();
    return jsonOk({ loggedOut: true });
  } catch (e) {
    return handleError(e);
  }
}
