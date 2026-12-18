import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { lookupCountry } from './geoip';
import { sendToTenantUsers } from './notifications';
import { sendMail, mailConfig, absoluteUrl } from './mailer';
import { tenantTzOffsetMin, tenantBrandName } from './tenant';
import { formatTenantMoment } from './tenantTime';
import {
  deviceIdentity, maskIp, loginVerdict, alertQuotaVerdict,
  alertTitle, alertBody, countryName, loginAlertConfig,
  ALERT_WINDOW_MS, type KnownSet,
} from './loginDeviceSpec';

// 异地 / 新设备登录提醒 —— 服务层。PRD `docs/prd/2026-08-06-login-alert.md`。
//
// ── 这个文件唯一的落点是 `recordLogin()` ─────────────────────────────────
// 判定 → 落库 → 发信,三件事绑在一起,不许在别处再写一遍。
// 与 `passwordReset.applyReset` 同一模式:多个入口(登录 / 注册)共用一个终点,
// 少一步的形态是**静默的**(玩家以为有提醒保护,实际那条路从来不发)。
//
// ── 全程 best-effort,绝不挡住登录 ───────────────────────────────────────
// 这里做的任何事(地理解析、发站内信、发邮件)失败都不该让玩家登不进来。
// 调用点还会再包一层 `.catch()`,这里自己也吞 —— 两层是有意的:
// 调用点那层防的是"我忘了在这里 try",这里这层防的是"部分成功后半途抛出"。

/** 冷启动种子:该玩家当前还有效的会话,最多看这么多条 —— 够覆盖他手上的设备了 */
const SEED_SESSION_LIMIT = 20;

// ── 读侧(玩家安全中心 + 后台用户抽屉共用)────────────────────────────────

export interface LoginEventView {
  id: string;
  at: Date;
  countryName: string | null;
  deviceLabel: string;
  newDevice: boolean;
  newCountry: boolean;
  notified: boolean;
  /**
   * **只给后台**。玩家侧的调用一律传 `withIp: false`(键根本不出现)。
   *
   * ⚠️ **2026-09-06 起这里可能是完整 IP**,所以字段名从 `ipMasked` 改成了 `ip` ——
   * 把完整值塞进一个叫「masked」的字段,类型本身就在撒谎,而下一个人会照着名字
   * 把它透给玩家侧。值 = `ip ?? ipMasked`:新行有完整值,存量行只有脱敏值(补不回来)。
   */
  ip?: string | null;
}

/**
 * 某个玩家的最近登录记录。
 *
 * **玩家与后台走同一个函数**,口径就只有一份 —— 两处各写一遍的结果是客服和玩家
 * 对着两份对不上的记录说话,而那正是玩家最需要相信我们的时刻。
 * 差别只有 `withIp`:后台多一列脱敏 IP。
 */
export async function listLoginEvents(args: {
  tenantId: string;
  userId: string;
  limit?: number;
  withIp?: boolean;
}): Promise<LoginEventView[]> {
  const rows = await prisma.loginEvent.findMany({
    // **双作用域**:租户 + 用户。少任一个都是越权读
    where: { tenantId: args.tenantId, userId: args.userId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(args.limit ?? 20, 1), 100),
  });
  return rows.map((r) => ({
    id: r.id,
    at: r.createdAt,
    countryName: countryName(r.country),
    deviceLabel: r.deviceLabel,
    newDevice: r.newDevice,
    newCountry: r.newCountry,
    notified: r.notifiedAt != null,
    // 新行给完整 IP,存量行回落到脱敏值 —— 两种形态如实透出,不伪装成同一种。
    ...(args.withIp ? { ip: r.ip ?? r.ipMasked } : {}),
  }));
}

// ── 已知集合 ───────────────────────────────────────────────────────────────

/**
 * 该玩家近 N 天出现过的设备与国家。
 *
 * **集合两边都空 = 从没判定过**,`loginVerdict` 据此走冷启动分支。
 * 所以这里查不到东西时**不能**返回一个"含本次"的集合去凑数 —— 冷启动的种子
 * 由 `seedFromSessions` 单独补,两件事分开才说得清。
 */
async function knownSet(userId: string, windowDays: number, now: Date): Promise<KnownSet> {
  const since = new Date(now.getTime() - windowDays * 86_400_000);
  const rows = await prisma.loginEvent.findMany({
    where: { userId, createdAt: { gte: since } },
    select: { deviceHash: true, country: true },
    // 上限防的是"一个玩家攒了十万行"把内存吃掉;去重后的基数远小于这个数
    take: 500,
    orderBy: { createdAt: 'desc' },
  });
  const devices = new Set<string>();
  const countries = new Set<string>();
  for (const r of rows) {
    devices.add(r.deviceHash);
    if (r.country) countries.add(r.country);
  }
  return { devices, countries };
}

/**
 * 冷启动种子。**这是不做回填脚本的代价对冲。**
 *
 * 上线当天,所有存量玩家的已知集合都是空的。什么都不做的话,他们下一次登录
 * 全部会被判成「新设备」—— 几万条提醒同时发出去,而且每一条都是错的。
 *
 * 不写回填脚本(研发阶段纪律:不预先造迁移设施),改成判定当场取种子:
 * 该玩家**当前还有效的会话**里的 UA 就是他手上的设备,`User.lastCountry`/`country`
 * 就是他去过的地方。把它们当作已知,老玩家的第一次登录就落进「已知」而不是「新设备」。
 *
 * **依赖调用顺序**:`recordLogin()` 必须在 `createSession()` **之后**跑,
 * 这样本次登录的会话行已经在库里,种子里必然包含本次这台设备。
 * 顺序反了的话种子里没有它 —— 那就正好是这个函数要防的提醒风暴。
 * `test/loginAlert.test.ts` 有一条源码守卫钉住这个先后。
 */
async function seedFromSessions(userId: string, now: Date): Promise<KnownSet> {
  const [sessions, user] = await Promise.all([
    prisma.session.findMany({
      where: { userId, expiresAt: { gt: now } },
      select: { userAgent: true },
      take: SEED_SESSION_LIMIT,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { country: true, lastCountry: true } }),
  ]);
  const devices = new Set(sessions.map((s) => deviceIdentity(s.userAgent).hash));
  const countries = new Set<string>();
  if (user?.country) countries.add(user.country);
  if (user?.lastCountry) countries.add(user.lastCountry);
  return { devices, countries };
}

// ── 唯一落点 ───────────────────────────────────────────────────────────────

export interface RecordLoginResult {
  /** 落了哪一种行 */
  kind: 'baseline' | 'known' | 'alert' | 'skipped';
  newDevice: boolean;
  newCountry: boolean;
  /** 真的发出去了没有(被降噪闸拦下 / 租户关了开关 → false) */
  notified: boolean;
  /** 没发的原因,只给日志与 E2E 看 */
  reason?: string;
}

/**
 * 记录一次登录并在需要时发提醒。**登录路径上的唯一入口。**
 *
 * `baselineOnly` 给注册用:注册即首个设备,提醒它是纯噪音。
 * 注意它仍然**落一行** —— 那一行就是这个玩家的第一条基线。
 */
export async function recordLogin(args: {
  tenant: Tenant;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  host?: string | null;
  baselineOnly?: boolean;
  now?: Date;
}): Promise<RecordLoginResult> {
  const now = args.now ?? new Date();
  const cfg = loginAlertConfig(args.tenant.config);
  const dev = deviceIdentity(args.userAgent);
  // 地理 fail-open:解析不出就是 null,登录照常(与 geoip.ts 全链路口径一致)
  const country = await lookupCountry(args.ip).catch(() => null);
  const ipMasked = maskIp(args.ip);

  const base = {
    tenantId: args.tenant.id,
    userId: args.userId,
    deviceHash: dev.hash,
    deviceLabel: dev.label,
    country,
    // **两列一起写,同一刻、同一处** —— 脱敏值是完整值的纯函数,分开写才会漂。
    // `ip` 是 2026-09-06 PO 拍板加的(后台用户列表要显示最后登录 IP);
    // `ipMasked` 保留,因为存量行只有它、玩家侧那条路径也只给它。
    ipMasked,
    ip: (args.ip ?? '').trim() || null,
  };

  // 注册:只建基线。**不做判定** —— 第一台设备没有"新"可言
  //
  // ⚠️ `baseline: true` **必须写进这一行**(2026-09-19,积木台批 4)。`user.login` 的
  // anti-join 补漏把这张表当源表,基线行不标出来就会被补成一条登录事件 ——
  // 而注册不是登录。后果与理由写在 `prisma/schema.prisma` 那一列上,别在这里重抄。
  if (args.baselineOnly) {
    await prisma.loginEvent.create({ data: { ...base, newDevice: false, newCountry: false, baseline: true } });
    return { kind: 'baseline', newDevice: false, newCountry: false, notified: false };
  }

  let known = await knownSet(args.userId, cfg.knownWindowDays, now);
  // 从没判定过 → 取会话/国家做种子。**种子非空时就不再是冷启动**:
  // 老玩家手上这台设备会命中种子,落进「已知」而不是「新设备」。
  if (known.devices.size === 0 && known.countries.size === 0) {
    known = await seedFromSessions(args.userId, now);
  }

  const verdict = loginVerdict({ known, deviceHash: dev.hash, country });

  if (verdict.kind !== 'alert') {
    await prisma.loginEvent.create({ data: { ...base, newDevice: false, newCountry: false } });
    return { kind: verdict.kind, newDevice: false, newCountry: false, notified: false };
  }

  // 命中了。先决定发不发,再落行 —— `notifiedAt` 要跟着落进同一行。
  let notified = false;
  let reason: string | undefined;

  if (!cfg.enabled) {
    reason = '租户关闭了登录提醒';
  } else {
    const sentInWindow = await prisma.loginEvent.count({
      where: {
        userId: args.userId,
        notifiedAt: { gte: new Date(now.getTime() - ALERT_WINDOW_MS) },
      },
    });
    const quota = alertQuotaVerdict(sentInWindow, cfg.maxPerDay);
    if (!quota.ok) {
      reason = quota.reason;
    } else {
      notified = await deliver({
        tenant: args.tenant, userId: args.userId, host: args.host ?? null, now,
        deviceLabel: dev.label, country, newDevice: verdict.newDevice, newCountry: verdict.newCountry,
      });
      if (!notified) reason = '投递全部失败';
    }
  }

  // **无论发没发都落行**。被闸拦下的那些行是事后追查最有用的东西:
  // 「那天他登录了 11 次」这条事实,只有这些行留得住。
  await prisma.loginEvent.create({
    data: {
      ...base,
      newDevice: verdict.newDevice,
      newCountry: verdict.newCountry,
      notifiedAt: notified ? now : null,
    },
  });

  return { kind: 'alert', newDevice: verdict.newDevice, newCountry: verdict.newCountry, notified, reason };
}

// ── 投递 ───────────────────────────────────────────────────────────────────

/**
 * 站内信必发,邮件条件发。**返回「至少送出去一条」**。
 *
 * 邮件的三个条件少一条就静默跳过、不算失败:
 * ① 玩家有**已验证**邮箱(注册时填过但没完成验证的不算 —— 与密码找回同一口径);
 * ② 租户配了 SMTP;
 * ③ 没被上层的降噪闸拦下(那在调用方已经判过)。
 *
 * 站内信与邮件**互不阻塞**:邮件炸了不能让站内信也没发出去。
 */
async function deliver(args: {
  tenant: Tenant;
  userId: string;
  host: string | null;
  now: Date;
  deviceLabel: string;
  country: string | null;
  newDevice: boolean;
  newCountry: boolean;
}): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: args.userId },
    select: { email: true, emailVerifiedAt: true },
  });
  const verifiedEmail = user?.emailVerifiedAt && user.email ? user.email : null;

  const title = alertTitle(args);
  const body = alertBody({
    whenText: formatTenantMoment(args.now, tenantTzOffsetMin(args.tenant)),
    countryName: countryName(args.country),
    deviceLabel: args.deviceLabel,
    newDevice: args.newDevice,
    newCountry: args.newCountry,
    // 没绑已验证邮箱的人才劝他去绑 —— 这是整个功能里唯一能提高自身覆盖率的东西:
    // 提醒只有走出被接管的账号才算数,而走出去的唯一通道就是已验证邮箱。
    emailHint: !verifiedEmail,
  });

  let any = false;

  // ① 站内信:必发
  try {
    await sendToTenantUsers({
      tenantId: args.tenant.id,
      senderLabel: tenantBrandName(args.tenant),
      title,
      body,
      targetUserId: args.userId,
    });
    any = true;
  } catch (e) {
    console.error('[loginAlert] 站内信失败', e);
  }

  // ② 邮件:带外通道。账号真被接管时,接管者看得到站内信,而真主人只在邮箱里看得到
  if (verifiedEmail && mailConfig(args.tenant)) {
    try {
      // 链接必须用**请求的 Host**。白标下每个租户一个域,用环境变量拼会指向别人家
      const link = args.host ? absoluteUrl(args.host, '/account/security') : null;
      const res = await sendMail(args.tenant, {
        to: verifiedEmail,
        subject: `【${tenantBrandName(args.tenant)}】${title}`,
        text: link ? `${body}\n\n查看登录记录:${link}` : body,
      });
      if (res.ok) any = true;
      else console.error('[loginAlert] 邮件未送出', res.reason, res.message);
    } catch (e) {
      console.error('[loginAlert] 邮件异常', e);
    }
  }

  return any;
}

// ── 保留期清理(调度任务 `login-event-cleanup`)──────────────────────────

/**
 * 删除超保留期的登录记录。**按租户各自的配置删** ——
 * 一刀切用平台默认的话,租户把保留期调长了也不生效(假配置面的另一种形态)。
 */
export async function cleanupLoginEvents(now: Date): Promise<{ tenants: number; deleted: number; operatorDeleted: number }> {
  const tenants = await prisma.tenant.findMany({ select: { id: true, config: true } });
  let deleted = 0;
  let operatorDeleted = 0;
  for (const t of tenants) {
    const { retentionDays } = loginAlertConfig(t.config);
    const before = new Date(now.getTime() - retentionDays * 86_400_000);
    const r = await prisma.loginEvent.deleteMany({
      where: { tenantId: t.id, createdAt: { lt: before } },
    });
    deleted += r.count;
    // 操作员登录留痕(`OperatorLoginEvent`,T36)**沿用同一个任务、同一份保留期**,不新增定时任务:
    // 扩表而不是另起一个清理 —— 另起的话,租户调长保留期只对玩家那张生效(假配置面的另一种形态)。
    // 同样**按租户 + 时间删**,带租户条件。
    const ro = await prisma.operatorLoginEvent.deleteMany({
      where: { tenantId: t.id, createdAt: { lt: before } },
    });
    operatorDeleted += ro.count;
  }
  return { tenants: tenants.length, deleted, operatorDeleted };
}
