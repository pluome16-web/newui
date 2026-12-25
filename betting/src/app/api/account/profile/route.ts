import { z } from 'zod';
import { TELEGRAM_FIELD } from '@/lib/identitySpec';
import { requireUser, requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
    if (!dbUser) throw new Error('用户不存在');

    const referralCount = await prisma.user.count({ where: { referredById: dbUser.id } });

    return jsonOk({
      id: dbUser.id,
      username: dbUser.username,
      telegram: dbUser.telegram,
      avatarUrl: dbUser.avatarUrl,
      displayName: dbUser.displayName,
      role: dbUser.role,
      twoFactorEnabled: dbUser.twoFactorEnabled,
      hasPaymentPassword: !!dbUser.paymentPasswordHash,
      birthday: dbUser.birthday ? dbUser.birthday.toISOString().slice(0, 10) : null,
      birthdaySet: !!dbUser.birthdaySetAt,
      referralCode: dbUser.referralCode,
      referralCount,
    });
  } catch (e) {
    return handleError(e);
  }
}

// Update editable profile fields: avatar (data URL / preset), telegram, and birthday
// (生日礼金资格;只能填一次,后续修改走客服).
const putSchema = z.object({
  avatarUrl: z.string().max(200_000).nullable().optional(), // ~150KB data URL cap
  telegram: TELEGRAM_FIELD.nullable().optional(),
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // YYYY-MM-DD
});

export async function PUT(req: Request) {
  try {
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const parsed = putSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    if (d.avatarUrl && !/^(data:image\/(png|jpeg|webp);base64,|\/)/.test(d.avatarUrl)) {
      return jsonError('头像格式不支持');
    }

    const base = {
      ...(d.avatarUrl !== undefined ? { avatarUrl: d.avatarUrl } : {}),
      ...(d.telegram !== undefined ? { telegram: d.telegram } : {}),
    };

    if (d.birthday !== undefined) {
      const bd = new Date(d.birthday + 'T00:00:00Z');
      if (Number.isNaN(bd.getTime())) return jsonError('生日格式不正确');
      if (bd.getTime() > Date.now()) return jsonError('生日不能是未来日期');
      // 只能填一次:用 birthdaySetAt=null 作为原子条件(防两次并发 PUT 都通过读-改-写 TOCTOU)。
      const res = await prisma.user.updateMany({
        where: { id: user.id, birthdaySetAt: null },
        data: { ...base, birthday: bd, birthdaySetAt: new Date() },
      });
      // 「联系在线客服」指的是站内那个客服面板(2026-08-10 起唯一入口)。
      // **这里不再拼任何联系方式**:接口回的这句话会显示在玩家正在看的那一页上,
      // 而那一页本来就够得到客服入口 —— 再给一串地址反而是第二个入口。
      //
      // 【勘误 2026-09-05,FP-04】原注释写的是「右下角那个悬浮球」。**服务端说不出方位**:
      // 入口位置随屏宽变(桌面右下角悬浮球 / 移动端个人中心),而接口不知道屏宽。
      // 这也是 FP-04 最后选「文案不指方位」而不是「按屏宽给不同指引」的决定性理由 ——
      // 共享组件覆盖不了这一处,而同一件事出现两种说法比一种含糊说法更糟。
      // 下面这句话与 `ProfileForm` 页面上那句**逐字相同**,别让它们分头演化。
      if (res.count === 0) {
        return jsonError('生日已设置,如需修改请联系在线客服。');
      }
    } else {
      await prisma.user.update({ where: { id: user.id }, data: base });
    }
    return jsonOk({ updated: true });
  } catch (e) {
    return handleError(e);
  }
}
