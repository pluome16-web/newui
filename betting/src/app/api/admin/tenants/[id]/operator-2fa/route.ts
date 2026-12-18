import { z } from 'zod';
import { requirePermission } from '@/lib/adminSession';
import {
  assertPlatformSuper, readTenantOperator2fa, setTenantOperator2faMode,
} from '@/lib/operatorTwoFactorPolicy';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 某个租户的**后台两步验证覆盖**(PRD `docs/prd/2026-09-24-operator-2fa-switch.md` §3.4)。
// 只放行平台侧超管:租户超管不能给自己关(闸在防的那个人,手里不该有关闸的开关)。
// 目标租户只取路径参数,不信请求体。

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    assertPlatformSuper(await requirePermission('tenants.manage'));
    const view = await readTenantOperator2fa(params.id);
    if (!view) return jsonError('租户不存在', 404);
    return jsonOk(view);
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({ mode: z.enum(['follow', 'on', 'off']) });

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  try {
    const op = await requirePermission('tenants.manage');
    assertPlatformSuper(op);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    if (!(await readTenantOperator2fa(params.id))) return jsonError('租户不存在', 404);
    const mode = parsed.data.mode === 'follow' ? null : parsed.data.mode;
    const { changed } = await setTenantOperator2faMode(params.id, mode, op.email);
    return jsonOk({ ...(await readTenantOperator2fa(params.id)), changed });
  } catch (e) {
    return handleError(e);
  }
}
