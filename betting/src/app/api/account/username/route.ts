import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireUser } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { normalizeUsername, displayUsername } from '@/lib/identitySpec';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

const schema = z.object({
  username: z.string().min(3, '账号至少 3 位').max(20).regex(/^[a-zA-Z0-9_]+$/, '只能含字母、数字、下划线'),
});

export async function PUT(req: Request) {
  try {
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const username = normalizeUsername(parsed.data.username);
    const displayName = displayUsername(parsed.data.username);

    // **只改大小写不算占用**:`admin1` 想改成 `Admin1` 时,登录键没变、
    // 查出来的「占用者」正是他自己 —— 按占用拦掉的话,玩家永远改不了自己名字的写法。
    if (username === user.username) {
      if (displayName === user.displayName) return jsonOk({ username: displayName });
      await prisma.user.update({ where: { id: user.id }, data: { displayName } });
      return jsonOk({ username: displayName });
    }
    const taken = await prisma.user.findUnique({
      where: { tenantId_username: { tenantId: user.tenantId, username } },
    });
    if (taken) return jsonError('该用户名已被占用', 409);

    await prisma.user.update({
      where: { id: user.id },
      data: { username, displayName },
    });
    await writeAudit({ tenantId: user.tenantId, actorLabel: username, action: 'user.username_change', targetType: 'user', targetId: user.id });
    // 回给前端的是**展示写法**,不是登录键 —— 回小写的话玩家刚输入 `VIP888`、
    // 保存后界面当场变成 `vip888`,看起来像被系统改了名。
    return jsonOk({ username: displayName });
  } catch (e) {
    return handleError(e);
  }
}
