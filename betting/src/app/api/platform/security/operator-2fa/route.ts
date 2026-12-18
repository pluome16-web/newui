import { z } from 'zod';
import { requireOperator } from '@/lib/adminSession';
import { assertPlatformSuper, readPlatformOperator2fa, setPlatformOperator2fa } from '@/lib/operatorTwoFactorPolicy';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台两步验证的**平台总开关**(PRD `docs/prd/2026-09-24-operator-2fa-switch.md` §3.4)。
// 只放行平台侧超管;不进审批闸,改动写审计(与开关写入同一个事务)。

export async function GET() {
  try {
    assertPlatformSuper(await requireOperator());
    return jsonOk({ enabled: await readPlatformOperator2fa() });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({ enabled: z.boolean() });

export async function PUT(req: Request) {
  try {
    const op = await requireOperator();
    assertPlatformSuper(op);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    const { changed } = await setPlatformOperator2fa(parsed.data.enabled, op.email);
    return jsonOk({ enabled: parsed.data.enabled, changed });
  } catch (e) {
    return handleError(e);
  }
}
