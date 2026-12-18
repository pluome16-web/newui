import { requireOperator } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { generateSecret, otpauthUrl } from '@/lib/totp';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台操作员**自助**开通两步验证:先拿密钥,再用动态码确认开启。
//
// ⚠️ 2026-08-07 补。此前登录处的校验分支一直是完整的(`twoFactorEnabled && twoFactorSecret`
// → 验码 + 防重放),`Operator.twoFactorSecret / lastTotpStep` 两列也早就在 —— 但**全仓没有
// 任何地方写入这个密钥**,也就是没有开通入口。结果是这道闸永远走不到,平台超管实际是纯密码。
// 这是「校验写好了、开关没接上」的典型形态:代码看着齐全,防护值为零。
export async function POST() {
  try {
    const op = await requireOperator();
    if (op.twoFactorEnabled) return jsonError('两步验证已开启');
    const secret = generateSecret();
    await prisma.operator.update({ where: { id: op.id }, data: { twoFactorSecret: secret } });
    // 标签用邮箱:验证器 App 里同时装了多个后台账号时,靠它区分。
    return jsonOk({ secret, otpauthUrl: otpauthUrl(secret, op.email, 'BettingSaaS Admin') });
  } catch (e) {
    return handleError(e);
  }
}
