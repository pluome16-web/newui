import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { verifyPasswordOrBurn, isLocked, clearOperatorFailures } from '@/lib/auth';
import { failOperatorAttempt } from '@/lib/operatorLockAlert';
import { recordOperatorLogin } from '@/lib/operatorLoginAlert';
import { createAdminSession } from '@/lib/adminSession';
import { adminHostContext, operatorMatchesContext } from '@/lib/adminHost';
import { ADMIN_SIDES, sideOfOperator, type AdminSide } from '@/lib/adminSides';
import { verifyTotpStep } from '@/lib/totp';
import { writeAudit } from '@/lib/audit';
import { ipRateLimit } from '@/lib/rateLimit';
import { clientIp } from '@/lib/clientIp';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { normalizeOperatorEmail } from '@/lib/identitySpec';
import { loginRequiresTotp, lockedRetryText } from '@/lib/operatorSecuritySpec';
import { operator2faPolicyFor } from '@/lib/operatorTwoFactorPolicy';
import { lockedRetryMessage } from '@/lib/lockNotice';

const schema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(128),
  token: z.string().max(8).optional(),
  // 从**哪个登录入口**提交的(`/platform/login` 还是 `/admin/login`)。
  // 它由页面自己带上,所以**它不是一道授权闸** —— 真正拦人的是两个 layout 里的
  // `accessVerdict`(读会话,伪造不了)与域名分离(`adminHost`,请求根本到不了)。
  // 这里做的是「走错门就登不进去」,目的在于**别让租户运营从话术里发现平台后台存在**。
  side: z.enum(ADMIN_SIDES as unknown as [AdminSide, ...AdminSide[]]),
});

// Operator (backoffice) login — authenticates against the Operator store, which
// is entirely separate from players. Players have no Operator record.
export async function POST(req: Request) {
  try {
    // **取不到就是 null,不要回落成字面量**(2026-08-31)。这里原来 import 的是
    // `rateLimit` 里那个同名薄封装,它取不到时返回字符串 `'unknown'` —— 而
    // `clientIp.ts` 的说明第一句就写着不许这么做:那个值会让「取不到」和「某个真实 IP」
    // 在下游混成一个值。实测本机审计表 47 行 admin.login 的 ip 就是字面量 'unknown',
    // 比空着更糟 —— 那一列**看起来是填了的**。
    const ip = clientIp(req.headers) ?? undefined;
    const rl = await ipRateLimit(req, 'admin-login', 8, 5 * 60 * 1000);
    // 剩余时长编进话术(2026-09-22 PO 拍板):原来只说「请稍后再试」,不带具体分钟数 ——
    // 与账号锁定(`lockedRetryText`)撞的是同一道 PO 截图。算法与文案风格与账号锁定同一份
    // (`lockedRetryMessage`),不发明第三种措辞:`retryAfterMs` 换成一个「解锁时刻」喂给它。
    if (!rl.ok) return jsonError(lockedRetryMessage('尝试过于频繁', new Date(Date.now() + rl.retryAfterMs), new Date()), 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入邮箱和密码');
    const { password, token, side } = parsed.data;
    // 登录键小写(2026-08-29,与玩家账号同一次口径统一)。此前存原样 + 精确匹配 ——
    // `Admin@X.com` 与 `admin@x.com` 是两个账号,而运营输错一个大写就登不进去,
    // 得到的还是「邮箱或密码错误」(为防枚举不区分),他会以为是密码问题。
    // 玩家侧的邮箱早就走 `normalizeEmail` 存小写了,这里是把最后一处补齐。
    const email = normalizeOperatorEmail(parsed.data.email);

    const operator = await prisma.operator.findUnique({ where: { email } });
    const invalid = () => jsonError('账号或密码错误', 401);
    if (operator && isLocked(operator.lockedUntil)) return jsonError(lockedRetryText(operator.lockedUntil, new Date()), 429);
    const passOk = await verifyPasswordOrBurn(password, operator?.passwordHash);
    if (!operator || !passOk) {
      // 锁号后果(审计 + 通知)由 `failOperatorAttempt` 一处承担 —— 直接调 `recordOperatorFailure`
      // 会静默丢掉「刚被锁」这个信号(T36,`test/operatorSecurityWiring.test.ts` 三个调用点各钉一条)。
      if (operator) await failOperatorAttempt(operator, { via: 'login_password', ip });
      return invalid();
    }
    // 走错登录入口 —— **按「账号或密码错误」同一口径回话,不提示"你该去另一个入口"**(PRD §3.2)。
    // 回一句「请去平台后台登录」等于向租户运营**确认了平台后台的存在**,而那是不可逆的;
    // 自己人走错门的代价只是多试一次。也**不累加失败次数** —— 密码是对的,锁号只会误伤自己人。
    if (sideOfOperator(operator.tenantId) !== side) return invalid();

    if (operator.status !== 'ACTIVE') return jsonError('账户已被停用', 403);

    // 后台两步验证开关(PRD 2026-09-24-operator-2fa-switch):关着时整段跳过 —— 不要码、不校验、不累计失败、
    // 不写 `lastTotpStep`(重新打开后重放保护照旧)。开着时与改前逐行相同。取值只走 `operator2faPolicyFor`。
    const twoFactorOn = await operator2faPolicyFor(operator);
    let totpStep: number | null = null;
    if (loginRequiresTotp(operator, twoFactorOn) && operator.twoFactorSecret) {
      if (!token) return jsonError('需要两步验证动态码', 428);
      totpStep = verifyTotpStep(operator.twoFactorSecret, token);
      if (totpStep === null) { await failOperatorAttempt(operator, { via: 'login_totp', ip }); return jsonError('动态码错误', 401); }
      if (operator.lastTotpStep != null && totpStep <= operator.lastTotpStep) return jsonError('动态码已使用,请等待下一个', 401);
    }

    // Enforce backoffice domain separation (no-op if PLATFORM_ADMIN_HOST unset).
    //
    // **回话口径与上面「走错登录入口」完全一致 —— 都是 `invalid()`**(2026-09-01 盘点 #6)。
    // 此前这里明说「请在平台后台域名登录」/「请在该租户的后台域名登录」,而它出现在
    // **密码校验通过之后** —— 等于同时确认了两件事:这对凭据有效 · 这个账号属于哪一侧。
    // 跨租户那一半更刺眼:在 B 租户域名上试 A 租户运营的凭据,会被告知「这对凭据在别家有效」。
    //
    // 那句话正是上面 13 行注释明令禁止的那种(「等于向租户运营确认了平台后台的存在,
    // 而那是不可逆的」)—— 同一个文件里两道门禁对同一件事给了相反的口径。
    // 代价与走错入口一致:自己人走错域名要自己想起正确地址。**同样不累加失败次数**
    //(密码是对的,锁号只会误伤自己人)。
    if (!operatorMatchesContext(operator, await adminHostContext())) {
      return invalid();
    }

    await clearOperatorFailures(operator);
    if (totpStep != null) await prisma.operator.update({ where: { id: operator.id }, data: { lastTotpStep: totpStep } });
    await createAdminSession(operator.id);
    // 陌生设备 / 陌生国家提醒(T36,PRD §3.2)。**必须在建会话之后**:冷启动种子读的是当前有效会话,
    // 本次这台设备要已经在里面。全程 best-effort —— 判定 / 落行 / 发信任何一步失败都不许挡住登录,
    // 但要在服务端日志留一行(静默失败是最坏形态)。平台操作员由函数内部直接返回。
    await recordOperatorLogin({
      operator: { id: operator.id, tenantId: operator.tenantId, email: operator.email },
      ip: ip ?? null,
      userAgent: req.headers.get('user-agent'),
    }).catch((e) => console.error('[operatorLogin] 陌生设备提醒失败(不影响登录)', { operatorId: operator.id, error: e }));
    await writeAudit({
      tenantId: operator.tenantId,
      actorLabel: operator.email,
      action: 'admin.login',
      ip,
    });
    return jsonOk({ id: operator.id, email: operator.email, isSuper: operator.isSuper });
  } catch (e) {
    return handleError(e);
  }
}
