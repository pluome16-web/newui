import 'server-only';
import { prisma } from './prisma';
import { bumpTenantCache, cachedTenantById } from './tenantCache';
import { updateTenantConfigInTx } from './tenant';
import { writeAudit } from './audit';
import { DomainError } from './domainError';
import { sendOperatorNotice } from './operatorAlertRecipients';
import {
  OPERATOR_2FA_PLATFORM_KEY, OPERATOR_2FA_SWITCH_FORBIDDEN, operator2faPolicy, parsePlatformOperator2fa,
  parseTenantOperator2faMode, type TenantOperator2faMode,
} from './operatorSecuritySpec';

// 后台两步验证开关的读写(PRD `docs/prd/2026-09-24-operator-2fa-switch.md`)。判定口径在纯层
// `operatorSecuritySpec`;这里只负责取数、写入、留痕。**读取出错一律按「开启」**:
// 把「库连不上」翻译成「不问动态码」,就是在最不该放行的时候放行。

export async function readPlatformOperator2fa(): Promise<boolean> {
  const row = await prisma.systemState.findUnique({ where: { key: OPERATOR_2FA_PLATFORM_KEY } });
  return parsePlatformOperator2fa(row?.value);
}

/** 这个操作员此刻的两步验证是否开启。登录、共用外壳、两个账号安全页都只调这一个。 */
export async function operator2faPolicyFor(op: { tenantId: string | null }): Promise<boolean> {
  try {
    const platformEnabled = await readPlatformOperator2fa();
    if (op.tenantId === null) return platformEnabled;
    const tenant = await cachedTenantById(op.tenantId);
    return operator2faPolicy({
      platformEnabled, tenantMode: parseTenantOperator2faMode(tenant?.config), isPlatformOperator: false,
    });
  } catch (e) {
    console.error('[operator2fa] 读取两步验证开关失败,按「开启」处理', { tenantId: op.tenantId, error: e });
    return true;
  }
}

class Operator2faSwitchForbidden extends DomainError {
  constructor() { super(OPERATOR_2FA_SWITCH_FORBIDDEN, 403); }
}

/** 两个改开关接口的门:只认平台侧的超管(`tenantId` 为空且 `isSuper`)。租户超管一律拒。 */
export function assertPlatformSuper(op: { tenantId: string | null; isSuper: boolean }): void {
  if (op.tenantId !== null || op.isSuper !== true) throw new Operator2faSwitchForbidden();
}

export async function setPlatformOperator2fa(enabled: boolean, actorLabel: string): Promise<{ changed: boolean }> {
  const before = await readPlatformOperator2fa();
  if (before === enabled) return { changed: false };
  const value = enabled ? '1' : '0';
  await prisma.$transaction(async (tx) => {
    await tx.systemState.upsert({
      where: { key: OPERATOR_2FA_PLATFORM_KEY },
      create: { key: OPERATOR_2FA_PLATFORM_KEY, value },
      update: { value },
    });
    await writeAudit({
      tx, tenantId: null, actorLabel, action: 'security.operator2fa_platform_change',
      targetType: 'SystemState', targetId: OPERATOR_2FA_PLATFORM_KEY,
      metadata: { before, after: enabled },
    });
  });
  return { changed: true };
}

export interface TenantOperator2faView {
  /** 租户覆盖;null = 跟随平台。 */
  mode: TenantOperator2faMode | null;
  platformEnabled: boolean;
  /** 这个租户的操作员此刻实际生效的值。 */
  effective: boolean;
}

export async function readTenantOperator2fa(tenantId: string): Promise<TenantOperator2faView | null> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  if (!tenant) return null;
  const platformEnabled = await readPlatformOperator2fa();
  const mode = parseTenantOperator2faMode(tenant.config);
  return { mode, platformEnabled, effective: operator2faPolicy({ platformEnabled, tenantMode: mode, isPlatformOperator: false }) };
}

const MODE_LABEL: Record<'on' | 'off' | 'follow', string> = { on: '强制开启', off: '关闭', follow: '跟随平台' };

export async function setTenantOperator2faMode(
  tenantId: string, mode: TenantOperator2faMode | null, actorLabel: string,
): Promise<{ changed: boolean }> {
  // 改前值在锁内读(回调拿到的是锁内刚读出来的配置);用对象装,避免 TS 把回调外的变量收窄成 null。
  const seen: { before: TenantOperator2faMode | null } = { before: null };
  // 配置改动与审计同一个事务:审计写不进去,开关也不许变(安全强度被改了却查无痕迹,是最坏形态)。
  await prisma.$transaction(async (tx) => {
    await updateTenantConfigInTx(tx, tenantId, (cfg) => {
      seen.before = parseTenantOperator2faMode(cfg);
      if (seen.before === mode) return;
      const security = { ...((cfg.security as Record<string, unknown> | undefined) ?? {}) };
      if (mode === null) delete security.operator2fa;
      else security.operator2fa = mode;
      if (Object.keys(security).length === 0) delete cfg.security;
      else cfg.security = security;
    });
    if (seen.before === mode) return;
    await writeAudit({
      tx, tenantId, actorLabel, action: 'security.operator2fa_tenant_change', targetType: 'Tenant', targetId: tenantId,
      metadata: { before: seen.before ?? 'follow', after: mode ?? 'follow' },
    });
  });
  await bumpTenantCache().catch(() => {});
  const before = seen.before;
  if (before === mode) return { changed: false };

  // 事务外、尽力而为:通知发不出去不撤销已生效的改动(`sendOperatorNotice` 内部逐人留日志)。
  const supers = await prisma.operator.findMany({
    where: { tenantId, isSuper: true, status: 'ACTIVE' }, select: { id: true },
  });
  const platformEnabled = await readPlatformOperator2fa();
  const effective = operator2faPolicy({ platformEnabled, tenantMode: mode, isPlatformOperator: false });
  await sendOperatorNotice({
    tenantId,
    recipientIds: supers.map((s) => s.id),
    senderLabel: '账号安全',
    what: '后台两步验证开关变更',
    title: effective ? '后台两步验证已开启' : '后台两步验证已被平台关闭',
    body: `平台管理员 ${actorLabel} 把本租户的后台两步验证设置从「${MODE_LABEL[before ?? 'follow']}」改为「${MODE_LABEL[mode ?? 'follow']}」。`
      + (effective ? '现在登录后台需要输入动态码,超级管理员须先绑定两步验证。' : '现在登录后台不再校验动态码,已绑定的设置会保留。'),
  });
  return { changed: true };
}
