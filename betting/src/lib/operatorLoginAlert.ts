import 'server-only';
import { prisma } from './prisma';
import { lookupCountry } from './geoip';
import { tenantTzOffsetMin } from './tenant';
import { formatTenantMoment } from './tenantTime';
import {
  deviceIdentity, maskIp, loginVerdict, alertQuotaVerdict, alertTitle, countryName,
  loginAlertConfig, ALERT_WINDOW_MS, type KnownSet,
} from './loginDeviceSpec';
import { operatorAlertRecipients, sendOperatorNotice } from './operatorAlertRecipients';
import { deviceAlertNotice } from './operatorSecuritySpec';

// 后台操作员的「陌生设备 / 陌生国家登录」提醒 —— 服务层。
// PRD `docs/prd/2026-09-20-operator-account-security.md` §3.2(战役「风控与审计整改」批 3 · T36)。
//
// ── 这个文件与玩家侧 `loginAlert.recordLogin` 的关系:判定共用,存储各一张 ────────────
// **判定只有一份**:`deviceIdentity` / `loginVerdict` / `alertQuotaVerdict` / `loginAlertConfig`
// 全部来自共享的 `loginDeviceSpec`,本文件**不许**另写一份(`test/operatorSecurityWiring.test.ts`
// 钉着:调用它们、且这里没有自己的判定函数)。玩家的登录记录表 `LoginEvent` 的 `userId` / `tenantId`
// 均非空、挂 `User` 外键,装不下操作员,所以存储另建同形的 `OperatorLoginEvent`(PO 2026-09-20 选 B)。
//
// **语义逐字对齐玩家侧**(读 `loginAlert.ts` 的顺序与注释):
// · 总开关(租户「登录提醒」的 `enabled`)关着 → **照判、照落行,只是不通知**
//   (被闸拦下的那些行是事后追查最有用的东西);
// · 冷启动(没有基线)不提醒,并用**当前还有效的会话**当种子;
// · 每日条数上限沿用租户 `loginAlert.maxPerDay`;
// · 国家解析失败 → fail-open,地理维度整个不参与(`loginVerdict` 里的口径)。
//
// **平台操作员(`tenantId === null`)直接返回**:不落行、不通知。`OperatorLoginEvent.tenantId` 非空,
// 通知表也要求租户非空 —— 给平台账号开收件箱是另一块工程(PRD §10)。
//
// **依赖调用顺序**:必须在 `createAdminSession()` **之后**调,这样本次登录的会话行已经在库里,
// 冷启动种子里必然包含本次这台设备 —— 顺序反了的话种子里没有它,老账号上线后第一次登录会被判成
// 「新设备」(那正是种子机制要防的提醒风暴)。`test/operatorSecurityWiring.test.ts` 钉这个先后。
//
// **不存原始 IP、不存 UA 原文**:只落 `deviceHash` / `deviceLabel` / 脱敏 IP(原始 IP 已在
// `OperatorSession.ip` 上,不再摊一份)。

/** 冷启动种子:该操作员当前还有效的会话,最多看这么多条 —— 够覆盖他手上的设备了 */
const SEED_SESSION_LIMIT = 20;

export interface RecordOperatorLoginResult {
  /** 落了哪一种行;平台操作员没有行 → `skipped` */
  kind: 'baseline' | 'known' | 'alert' | 'skipped';
  newDevice: boolean;
  newCountry: boolean;
  /** 真的发出去了没有(被降噪闸拦下 / 租户关了开关 → false) */
  notified: boolean;
  /** 没发 / 没落行的原因,只给日志与 E2E 看 */
  reason?: string;
}

/** 该操作员近 N 天出现过的设备与国家。**必须带租户条件**(隔离面)。 */
async function knownSet(tenantId: string, operatorId: string, windowDays: number, now: Date): Promise<KnownSet> {
  const since = new Date(now.getTime() - windowDays * 86_400_000);
  const rows = await prisma.operatorLoginEvent.findMany({
    where: { tenantId, operatorId, createdAt: { gte: since } },
    select: { deviceHash: true, country: true },
    // 上限防的是「一个操作员攒了十万行」把内存吃掉;去重后的基数远小于这个数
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
 * 冷启动种子:该操作员**当前还有效的会话**里的 UA 就是他手上的设备。
 * 只补设备维度 —— 操作员没有「常驻国家」这一列(玩家侧是 `User.country`),国家维度没有基线时
 * `loginVerdict` 逐维度判定、那一维不开口(「没见过」不等于「变了」)。
 */
async function seedFromSessions(operatorId: string, now: Date): Promise<KnownSet> {
  const sessions = await prisma.operatorSession.findMany({
    where: { operatorId, expiresAt: { gt: now } },
    select: { userAgent: true },
    take: SEED_SESSION_LIMIT,
    orderBy: { createdAt: 'desc' },
  });
  return { devices: new Set(sessions.map((s) => deviceIdentity(s.userAgent).hash)), countries: new Set<string>() };
}

/**
 * 记录一次操作员登录,并在需要时提醒本人与同租户管理员。**登录路径上的唯一入口。**
 * 抛出的异常由调用点接住(不许挡住登录);部分成功(某个收件人发不出去)在里面逐人吞、留日志。
 */
export async function recordOperatorLogin(args: {
  operator: { id: string; tenantId: string | null; email: string };
  ip: string | null;
  userAgent: string | null;
  now?: Date;
}): Promise<RecordOperatorLoginResult> {
  const { operator } = args;
  // 平台操作员不参与(见文件头)。**这一行是产品决定,不是省事** —— 拆掉它,`tenantId: null` 会撞非空约束。
  if (operator.tenantId === null) {
    return { kind: 'skipped', newDevice: false, newCountry: false, notified: false, reason: '平台操作员不参与' };
  }
  const tenantId = operator.tenantId;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return { kind: 'skipped', newDevice: false, newCountry: false, notified: false, reason: '租户不存在' };

  const now = args.now ?? new Date();
  const cfg = loginAlertConfig(tenant.config);
  const dev = deviceIdentity(args.userAgent);
  // 地理 fail-open:解析不出就是 null,登录照常(与 geoip.ts 全链路口径一致)
  const country = await lookupCountry(args.ip).catch(() => null);
  const ipMasked = maskIp(args.ip);
  const base = { tenantId, operatorId: operator.id, deviceHash: dev.hash, deviceLabel: dev.label, country, ipMasked };

  let known = await knownSet(tenantId, operator.id, cfg.knownWindowDays, now);
  // 从没判定过 → 取会话做种子。种子非空时就不再是冷启动:老账号手上这台设备命中种子,落进「已知」。
  if (known.devices.size === 0 && known.countries.size === 0) {
    known = await seedFromSessions(operator.id, now);
  }

  const verdict = loginVerdict({ known, deviceHash: dev.hash, country });

  if (verdict.kind !== 'alert') {
    await prisma.operatorLoginEvent.create({ data: { ...base, newDevice: false, newCountry: false } });
    return { kind: verdict.kind, newDevice: false, newCountry: false, notified: false };
  }

  // 命中了。先决定发不发,再落行 —— `notifiedAt` 要跟着落进同一行。
  let notified = false;
  let reason: string | undefined;

  if (!cfg.enabled) {
    // 总开关关着:照判、照落行(下面),只是不通知。
    reason = '租户关闭了登录提醒';
  } else {
    const sentInWindow = await prisma.operatorLoginEvent.count({
      where: { tenantId, operatorId: operator.id, notifiedAt: { gte: new Date(now.getTime() - ALERT_WINDOW_MS) } },
    });
    const quota = alertQuotaVerdict(sentInWindow, cfg.maxPerDay);
    if (!quota.ok) {
      reason = quota.reason;
    } else {
      const notice = deviceAlertNotice({
        title: alertTitle(verdict),
        accountEmail: operator.email,
        whenText: formatTenantMoment(now, tenantTzOffsetMin(tenant)),
        countryName: countryName(country),
        deviceLabel: dev.label,
        ipMasked,
        newDevice: verdict.newDevice,
        newCountry: verdict.newCountry,
      });
      const recipientIds = await operatorAlertRecipients({ tenantId, selfId: operator.id });
      const delivered = await sendOperatorNotice({
        tenantId, recipientIds, senderLabel: '账号安全', what: '陌生设备登录', ...notice,
      });
      notified = delivered > 0;
      if (!notified) reason = '投递全部失败';
    }
  }

  // **无论发没发都落行**。被闸拦下的那些行是事后追查最有用的东西。
  await prisma.operatorLoginEvent.create({
    data: { ...base, newDevice: verdict.newDevice, newCountry: verdict.newCountry, notifiedAt: notified ? now : null },
  });

  return { kind: 'alert', newDevice: verdict.newDevice, newCountry: verdict.newCountry, notified, reason };
}
