import { requireOperator } from '@/lib/adminSession';
import { jsonOk, handleError } from '@/lib/api';

/** 当前操作员的两步验证状态。**不回密钥** —— 密钥只在 setup 那一刻回一次。 */
export async function GET() {
  try {
    const op = await requireOperator();
    return jsonOk({ email: op.email, enabled: op.twoFactorEnabled });
  } catch (e) {
    return handleError(e);
  }
}
