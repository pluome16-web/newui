import { z } from 'zod';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/auth';
import { createSession } from '@/lib/session';
import { requireTenant, assertTenantOperationalFresh } from '@/lib/tenant';
import { evaluateMultiAccount } from '@/lib/risk';
import { verifyChallenge, CAPTCHA_COOKIE } from '@/lib/captcha';
import { ipRateLimit } from '@/lib/rateLimit';
import { clientIp } from '@/lib/clientIp';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { recordSignupCountry } from '@/lib/geoip';
import { recordLogin } from '@/lib/loginAlert';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { ACQ_DROP_KEYS, bumpAcqDrop, lastTouchFor } from '@/lib/acquisition';
import { VISITOR_COOKIE, referralCodeFromTouch } from '@/lib/acquisitionSpec';
import { normalizeEmail } from '@/lib/passwordResetSpec';
import { normalizeUsername, displayUsername, TELEGRAM_FIELD } from '@/lib/identitySpec';
import { newPlayerNo } from '@/lib/playerNoGen';
import { PLAYER_NO_MAX_TRIES } from '@/lib/playerNo';
import { currentVisitId } from '@/lib/visit';
import { findReferrerByCode } from '@/lib/referralCode';
import { newReferralCode } from '@/lib/referralCodeGen';
import { REFERRAL_CODE_INVALID_MSG, normalizeReferralCodeInput } from '@/lib/referralCodeSpec';

const schema = z
  .object({
    username: z.string().min(3, '账号至少 3 位').max(20).regex(/^[a-zA-Z0-9_]+$/, '账号只能含字母、数字、下划线'),
    password: z.string().min(8, '密码至少 8 位').max(128, '密码过长'),
    confirmPassword: z.string().max(128),
    telegram: TELEGRAM_FIELD.optional(),
    // **选填邮箱**(用户 2026-08-05 拍板 A)。填了也只是「已填写未验证」——
    // 注册那一刻不发验证信,先落库,引导他去安全中心验证。
    // **未验证的邮箱不参与找回**,界面上必须把这句说清楚,不能让人以为填了就万事大吉。
    //
    // zod 与注册表单的输入框**同批交付**:只改这里 = 玩家没地方填;
    // 只改表单 = 填了被静默丢掉。两种都不报错,守卫钉住两边都在。
    email: z.string().max(254).optional(),
    captcha: z.string().min(1, '请输入验证码').max(16),
    ref: z.string().max(64).optional(),
    // 这个码是注册框按推广来源**自动预填**的、玩家没改过(2026-09-28)。只影响埋点口径,
    // 不影响归属:服务端还会核它等于自己算出来的回落码,对不上就当玩家自己填的。
    refPrefilled: z.boolean().optional(),
  })
  .refine((d) => d.password === d.confirmPassword, { message: '两次密码不一致', path: ['confirmPassword'] });

/**
 * 取该访客本租户下的最后一次来源,整理成 `user.create` 能直接摊开的字段。
 *
 * **查不到 / 查报错一律走空值,注册照常成功** —— 让一个人因为分析组件出问题而注册不了,
 * 是比丢一条来源糟得多的结果(与「注册地国家」同一条口径)。
 * 但吞掉要**留信号**:失败计一次数,否则「来源全是空」分不清是没人带 UTM 来,
 * 还是这条查询一直在报错。
 */
async function lastTouchOnSignup(tenantId: string) {
  const visitorId = cookies().get(VISITOR_COOKIE)?.value;
  if (!visitorId) return { fields: {}, touch: null };
  try {
    const t = await lastTouchFor(tenantId, visitorId);
    // 直接访问来的人本来就没有来源。**空 ≠「直接」**,报表要能区分
    if (!t) return { fields: {}, touch: null };
    return {
      fields: {
        acqSource: t.utmSource,
        acqMedium: t.utmMedium,
        acqCampaign: t.utmCampaign,
        acqTerm: t.utmTerm,
        acqContent: t.utmContent,
        acqReferrerHost: t.referrerHost,
        acqLandingPath: t.landingPath,
        acqAt: t.createdAt,
      },
      // **同一条 touch 也是代理归属回落的依据**(2026-08-05)。查两次的话
      // 两条线可以看到不同的 touch(中间又来了一次访问),归属与渠道就对不上账了。
      touch: t,
    };
  } catch {
    bumpAcqDrop(ACQ_DROP_KEYS.lookupFailed).catch(() => {});
    return { fields: {}, touch: null };
  }
}

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `register`, 10, 10 * 60 * 1000);
    if (!rl.ok) return jsonError('注册过于频繁,请稍后再试', 429);

    const tenant = await requireTenant();
    // 停用租户不收新玩家(批五方案 B)—— 登录/提现在别的路由,不受影响。
    // Fresh 版:租户行进缓存后(§3.3),停用闸必须直读 status,不用手里这份行。
    await assertTenantOperationalFresh(tenant.id);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const { password, telegram, captcha } = parsed.data;
    // 玩家自己填的邀请码(手填,或邀请链接带进来的)。先规范化(去空白、转大写)——
    // 手输小写、从聊天里复制带空格都要认得;规范化后为空 = 没填。
    const ref = normalizeReferralCodeInput(parsed.data.ref) || undefined;
    // ── 账号:登录键小写、展示名留原样(2026-08-29 用户拍板)──────────────────
    // `Admin1` 与 `admin1` 是同一个人:唯一性、登录、改名全按小写的 `username` 判;
    // 玩家输入的原样存进 `displayName`,页面上显示他自己写的那个写法。
    // **规范化必须走同一个函数** —— 各处 `toLowerCase()` 一遍的形态是有人加第四个入口时
    // 漏掉,而那条路造出的大小写重名账号**不报错**(唯一约束按原样比,认为不重复)。
    const username = normalizeUsername(parsed.data.username);
    const displayName = displayUsername(parsed.data.username);
    // 格式不对就**当没填**,不拦注册 —— 选填字段不该成为注册失败的理由。
    // 归一化(小写去空白)与找回时的查询同一个函数,否则大小写不同会查不到人。
    const email = normalizeEmail(parsed.data.email);

    // Verify + consume the one-time captcha challenge (server-side; single attempt).
    const challengeId = cookies().get(CAPTCHA_COOKIE)?.value;
    if (!challengeId || !(await verifyChallenge(challengeId, captcha))) return jsonError('验证码错误', 400);
    cookies().delete(CAPTCHA_COOKIE);

    // ⚠️ **查重只查账号,不查邮箱、不查 Telegram**(2026-08-30 用户拍板维持现状,ADR-43)。
    // 账号是登录键,重了根本登不进来,所以必须当场拒;而联系方式重了不影响任何人登录。
    // 给联系方式加这一句的代价是两个真缺陷:① 谁都能注册时随手填别人的邮箱/Telegram
    // 且不去验证,真正的主人**永远绑不上自己的** —— 而找回密码只认已验证的邮箱;
    // ② 「已被占用」这句提示本身就是一台枚举器。邮箱的唯一性另有归宿:判在
    // **验证通过**那一刻(`emailVerify.ts`,advisory 锁内)。要推翻,先读 ADR-43 末尾三问。
    const existing = await prisma.user.findUnique({
      where: { tenantId_username: { tenantId: tenant.id, username } },
    });
    if (existing) return jsonError('该账号已被注册', 409);

    // 获客来源:把**注册前最后一次**可识别来源物化到账号上(PRD §3.5 / §3.9)。
    //
    // 并进 `user.create` 的 data 里,**不是建完号再更新一次** —— 那样天然原子,
    // 不需要引入事务;而两次写的话「注册成功但来源没写上」是一个不报错的结局,
    // 那个人的来源就永远丢了。
    //
    // 与 `referredById` 仍是**两条不同的线**:那个回答「谁带来的」(分佣依据),
    // 这些回答「从哪条路径来的」(渠道效果)。同一个推广员可以在多个渠道发链接。
    // 2026-08-05 起两条线之间多了**一个方向**的连接:注册没带推广码时,
    // 归属可以从来源回落过来(下方 `referralCodeFromTouch`)。反方向不成立 ——
    // 带了推广码不会去改写渠道位,那是采集口径,不该被注册请求覆盖。
    const acq = await lastTouchOnSignup(tenant.id);

    // 代理归属:**显式带的推广码永远优先**,它是玩家此刻正在用的那条链接。
    // 没带才回落到 30 天内的最后一次推广来源(判定见 `referralCodeFromTouch`)。
    const touchCode = referralCodeFromTouch(acq.touch, new Date());
    const fallbackCode = ref ? null : touchCode;
    // 注册框自动预填的码(见 `referral-code/prefill`)提交上来时已是显式 ref,归属照常按它走;
    // 但它**来自回落**,埋点仍记 lastTouch —— 否则预填一上线,「回落还在不在跑」的信号就断了。
    const prefilledFromTouch = ref != null && parsed.data.refPrefilled === true
      && ref === normalizeReferralCodeInput(touchCode);
    const refCode = ref ?? fallbackCode;

    let referredById: string | undefined;
    if (refCode) {
      // 查人只有一个实现(`findReferrerByCode`),注册框的实时校验接口调的是同一个 ——
      // 各查一遍的形态是「框里说有效、提交时被拒」。它内部先规范化(大写、去空白)再判格式。
      const referrer = await findReferrerByCode(tenant.id, refCode);
      if (referrer) referredById = referrer.id;
      // **玩家自己填的码查不到人 → 拦下**(PO 2026-09-11 定「拦住,提示改正」,返佣盘点 #5)。
      // 此前是静默当普通注册:注册框显示「已应用」、注册后没绑上,玩家与推广人都以为绑了,
      // 事后也没有任何地方能补绑。**回落来的码查不到仍然静默** —— 那是过期的推广来源,
      // 不是玩家此刻输入的东西,拦下来他也无从改正。
      else if (ref) return jsonError(REFERRAL_CODE_INVALID_MSG, 400);
    }
    // 回落**真的生效了**才算(码查不到人 = 过期/写错的推广码,不是一次回落归属)。
    const referredVia = referredById == null ? undefined : ((fallbackCode && !ref) || prefilledFromTouch ? 'lastTouch' as const : 'code' as const);

    // 密码哈希放在重试循环**之外**:bcrypt 是这条路径上最慢的一步(约 100ms),
    // 放进去的话每次撞号都要重算一遍。
    const passwordHash = await hashPassword(password);

    // ── 玩家编号:注册时分配(2026-08-29 用户拍板)────────────────────────────
    // **撞号就换一个重试**,而不是「先查再插」—— 后者在并发下会双双查到「没人用」
    // 然后一起插入,而注册正是高峰期天然并发的路径。让唯一约束当裁判。
    //
    // ⚠️ 只在**编号**撞时重试。用户名撞了要原样抛给上面的 409(那是玩家该看到的
    // 「该账号已被注册」),吞掉的话他会看到一个莫名其妙的失败。
    let user: Awaited<ReturnType<typeof prisma.user.create>> | null = null;
    for (let i = 0; i < PLAYER_NO_MAX_TRIES && !user; i++) {
      const playerNo = newPlayerNo();
      try {
        user = await prisma.user.create({
          data: {
            tenantId: tenant.id,
            username,
            displayName,
            playerNo,
            telegram: telegram || null,
            // 落库但 `emailVerifiedAt` 保持 null —— 这就是「已填写未验证」。
            email,
            passwordHash,
            role: 'PLAYER',
            referredById,
            ...acq.fields,
            // 推广码:10 位数字 + 大写字母(PO 2026-09-11)。数据库默认值还是旧的 25 位格式,
            // 这里不给就会落成旧码 —— `test/referralCode.test.ts` 钉着每个建号的地方都要给。
            referralCode: newReferralCode(),
          },
        });
      } catch (e) {
        const target = (e as { code?: string; meta?: { target?: unknown } })?.meta?.target;
        const onPlayerNo = Array.isArray(target) ? target.includes('playerNo') : String(target ?? '').includes('playerNo');
        const onRefCode = Array.isArray(target) ? target.includes('referralCode') : String(target ?? '').includes('referralCode');
        if ((e as { code?: string })?.code === 'P2002' && onPlayerNo) continue; // 撞号,换一个
        // 撞推广码同理:码是随机生成的,撞的只可能是别人的码,换一个即可(与编号共用重试次数)。
        if ((e as { code?: string })?.code === 'P2002' && onRefCode) continue;
        throw e;
      }
    }
    if (!user) return jsonError('注册繁忙,请重试', 503);

    // 归属地(注册地):按请求 IP 解析,只写一次。**内部已吞异常** —— 地理是增强不是闸,
    // 解析不出来或数据集没导入都只是 country 留空,注册照常成功。
    await recordSignupCountry(user.id, clientIp(req.headers));

    await createSession(user.id);
    // 异地 / 新设备提醒的**第一条基线**(2026-08-06)。`baselineOnly` = 只落行、不判定、不发信:
    // 注册即首个设备,提醒它是纯噪音。少了这一行的话,这个玩家的第二次登录会撞上空的
    // 已知集合、走冷启动分支 —— 结果是他真正换设备的那一次反而不提醒。
    // 顺序同登录路由:**必须在 createSession 之后**。`.catch` 吞,绝不挡注册。
    recordLogin({
      tenant, userId: user.id, baselineOnly: true,
      ip: clientIp(req.headers),
      userAgent: req.headers.get('user-agent'),
      host: req.headers.get('host'),
    }).catch((e) => console.error('[loginAlert] 注册基线失败', e));
    // 注册埋点(2026-08-02 小补):此前注册路由既无埋点也无审计,漏斗的**起点**不存在,
    // 于是注册转化率、新手 N 日留存这类问题连分母都算不出来。
    // 只记「是否经邀请码」这一个布尔,不记邀请码原文 —— 推荐关系的权威源是 User.referredById。
    // `referredVia` 是**回落有没有真的在跑**的唯一信号(2026-08-05)。没有它,
    // 「归属回落」这个机制上线后是死是活没人看得出来 —— 归属为空与归属回落成功
    // 在 User 表里长得一模一样(都只是一个 referredById)。
    AnalyticsEvents.userRegistered(prisma, {
      tenantId: tenant.id, userId: user.id,
      referred: referredById != null, referredVia, visitId: currentVisitId(),
    }).catch(() => {});
    // Multi-account/same-device detection at signup (best-effort; never blocks).
    try {
      await evaluateMultiAccount({ tenant, userId: user.id });
    } catch {
      /* ignore */
    }
    return jsonOk({ id: user.id, username: user.username });
  } catch (e) {
    return handleError(e);
  }
}
