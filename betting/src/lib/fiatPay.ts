import 'server-only';
// SGPay 租户配置(PRD §3.1)。存放在 `tenant.config.fiatPay.sgpay`,写入**只走**
// `updateTenantConfig`(锁内读改写);两把密钥 `encryptSecret` 密文入库,展示只给掩码。

import type { Tenant } from '@prisma/client';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { updateTenantConfig } from './tenant';
import { encryptSecret, decryptSecret } from './secretBox';
import { assertSafeOutboundUrl } from './outboundUrl';
import { sendToTenantOperators } from './notifications';
import {
  sgpayEnableErrors, midOk, channelCodeOk, rateAgeDays, rateIsStale, shouldBumpRateStamp, type SgpayChannelCfg,
  readContractFees, parseContractFees, contractFeesCanonical, contractFeeDisplay,
  type ContractFeeStored, type ContractFeeInput,
} from './sgpaySpec';

export interface SgpayStored {
  enabled?: boolean;
  apiBase?: string;
  mid?: string;
  /** encryptSecret 密文。 */
  apiKey?: string;
  signKey?: string;
  /** 按币种 map(D3 + 多币种留缝):{ CNY: "7.20" }。 */
  rates?: Record<string, string>;
  /**
   * 牌价**上次真的变过**的时刻(ISO,FP-07 2026-09-05)。
   *
   * 手填的静态牌价漂了不会报错 —— 表现是每笔按错价成交、系统一切正常。
   * 这个字段是那件事唯一的信号源。**只在 CNY 牌价的值确实变化时写**
   * (见 `saveSgpayConfig`):保存别的字段也刷新的话,这条信号永远显示"刚更新"。
   * 存量租户没有这个字段 → `rateIsStale` 判成"旧"(fail-closed,见那边说明)。
   */
  ratesUpdatedAt?: string;
  channels?: SgpayChannelCfg[];
  callbackIps?: string[];
  /**
   * 合同费率(T10d,D21):以子通道 code 为键,**不放进 `channels` 的元素里**(见 `sgpaySpec` 合同费率段)。
   * 资金闸登记在 `configAudit.GATES['fiatPay.sgpay.contractFees']`(方向 any)—— 改它走「放松管控」审批。
   */
  contractFees?: Record<string, ContractFeeStored>;
}

function readStored(tenant: Tenant): SgpayStored {
  const cfg = tenant.config as Record<string, unknown> | null;
  const fiatPay = (cfg?.fiatPay ?? {}) as Record<string, unknown>;
  return (fiatPay.sgpay ?? {}) as SgpayStored;
}

/** 解密后的运行时配置(建单/回调/轮询用)。未启用或未配全 → null(fail-closed)。 */
export interface SgpayRuntime {
  tenantId: string;
  apiBase: string;
  mid: string;
  apiKey: string;
  signKey: string;
  /** CNY 牌价字符串(1 USD 兑多少 CNY);缺失时建单被拒(Q7),这里原样透出。 */
  rateCny: string | undefined;
  channels: SgpayChannelCfg[];
  callbackIps: string[];
  /** 合同费率(按子通道 code);建单时把那条子通道的这一格快照进订单元数据(D21 复核只读快照)。 */
  contractFees: Record<string, ContractFeeStored>;
}

/**
 * 启用且凭据齐 → 运行时配置;否则 null。
 * 密文解不开(密钥轮换坏档)**抛错**而不是当未配 —— 静默当未配会把配置损坏
 * 显示成「租户没开」,与「密文可读性自检」cron 的判据一致。
 */
export function sgpayRuntime(tenant: Tenant): SgpayRuntime | null {
  const s = readStored(tenant);
  if (!s.enabled) return null;
  if (!s.apiBase || !s.mid || !s.apiKey || !s.signKey) return null;
  return {
    tenantId: tenant.id,
    apiBase: s.apiBase,
    mid: s.mid,
    apiKey: decryptSecret(s.apiKey),
    signKey: decryptSecret(s.signKey),
    rateCny: s.rates?.CNY,
    channels: s.channels ?? [],
    callbackIps: s.callbackIps ?? [],
    contractFees: readContractFees(s.contractFees),
  };
}

/**
 * 建单时写进订单元数据的合同费率快照(T10d,D21):`{ contractFee: { rateBps, fixedMinor } }`;
 * 这条子通道没配 → 空对象(不写这个键,复核判「核不了(无合同价快照)」)。按自有属性取,不走原型链。
 */
export function contractFeeSnapshotField(rt: SgpayRuntime, code: string): { contractFee?: ContractFeeStored } {
  if (!Object.prototype.hasOwnProperty.call(rt.contractFees, code)) return {};
  const f = rt.contractFees[code];
  return { contractFee: { rateBps: f.rateBps, fixedMinor: f.fixedMinor } };
}

/** 玩家端可见的通道清单(启用 + 通道开)。未启用 → 空数组(入口不出现)。 */
export function sgpayPlayerChannels(tenant: Tenant): Array<Pick<SgpayChannelCfg, 'code' | 'name' | 'minCny' | 'maxCny'>> {
  const s = readStored(tenant);
  if (!s.enabled) return [];
  return (s.channels ?? []).filter((c) => c.enabled).map(({ code, name, minCny, maxCny }) => ({ code, name, minCny, maxCny }));
}

function mask(enc: string | undefined, plain: () => string | null): { configured: boolean; tail: string | null } {
  if (!enc) return { configured: false, tail: null };
  const p = plain();
  return { configured: true, tail: p ? p.slice(-4) : null };
}

/** 后台配置面视图:密钥只给「已配置 + 尾 4 位」,绝不回显本体。 */
export function sgpayView(tenant: Tenant) {
  const s = readStored(tenant);
  const safeDecrypt = (enc?: string) => () => {
    try { return enc ? decryptSecret(enc) : null; } catch { return null; }
  };
  return {
    enabled: s.enabled ?? false,
    apiBase: s.apiBase ?? '',
    mid: s.mid ?? '',
    apiKey: mask(s.apiKey, safeDecrypt(s.apiKey)),
    signKey: mask(s.signKey, safeDecrypt(s.signKey)),
    rateCny: s.rates?.CNY ?? '',
    // 配置面要显示「已 N 天未变更」,所以这个时刻要下发(FP-07)。
    ratesUpdatedAt: s.ratesUpdatedAt ?? null,
    channels: s.channels ?? [],
    callbackIps: s.callbackIps ?? [],
    // 合同费率按 code 给**展示值**(费率 % / 每笔元)—— 换算只在服务端做,页面不自己算万分点。
    contractFees: Object.fromEntries(Object.entries(readContractFees(s.contractFees)).map(([code, f]) => [code, contractFeeDisplay(f)])),
  };
}

/**
 * 牌价新鲜度(FP-07)—— 后台监控面用。判定口径在纯层 `sgpaySpec`,这里只取值。
 * **未启用 SGPay 就不报**:没在收法币的租户,牌价旧不旧不是问题,报了只是噪声
 * (「正常的不许黄」—— 一页里只要有一行永远黄着,整页就没人看了)。
 */
export function sgpayRateStatus(tenant: Tenant | null): { enabled: boolean; rateCny: string | null; ageDays: number | null; stale: boolean } {
  const s = tenant ? readStored(tenant) : {};
  const enabled = !!s.enabled;
  return {
    enabled,
    rateCny: s.rates?.CNY ?? null,
    ageDays: rateAgeDays(s.ratesUpdatedAt),
    stale: enabled && rateIsStale(s.ratesUpdatedAt),
  };
}

export interface SgpaySaveInput {
  enabled: boolean;
  apiBase: string;
  mid: string;
  /** 明文;undefined/空串 = 不改(密钥只替换不回显)。 */
  apiKey?: string;
  signKey?: string;
  rateCny: string;
  channels: SgpayChannelCfg[];
  callbackIps: string[];
  /**
   * 合同费率(T10d)。**`undefined` = 这次不动合同费率**(原样保留);给了数组 = 整组按它重算
   * (没出现的 code 被删 —— 删掉一条子通道,它的合同费率跟着删,也算合同费率变更)。
   */
  contractFees?: ContractFeeInput[];
}

/** 一次保存算出来的东西(`mutate` 在锁内跑完之后才有值)。 */
export interface SgpaySaveOutcome {
  sensitiveChanged: string[];
  /** 改前 / 这次请求要的合同费率(规范后的落库形状)。审计按 code 记改前改后;两者相同 = 没动。 */
  contractFeesBefore: Record<string, ContractFeeStored>;
  contractFeesRequested: Record<string, ContractFeeStored>;
}

/**
 * 一次保存的「计划」:锁内要跑的 `mutate`(全部校验 + 组装),跑完之后读的结果,提交之后的兜底复查。
 * **外面那层写库的壳由调用方给**(直写 `updateTenantConfig`,或「放松管控」保存壳)。
 */
export interface SgpaySavePlan {
  mutate: (cfg: Record<string, unknown>) => Promise<void>;
  outcome: () => SgpaySaveOutcome;
  afterCommit: () => Promise<void>;
}

export class FiatPayConfigError extends DomainError {}

/**
 * 保存配置(§3.1)。三道闸,全部保存时判、逐项点名:
 *  ① api 域名走出站闸(SSRF 面 —— 与 RPC 节点同一道 `assertSafeOutboundUrl`);
 *  ② mid 全平台唯一(两租户同商户号 = 资金混账);
 *  ③ **启用态下每次保存都重跑启用校验**(否则启用后关掉唯一通道/清掉牌价,
 *     玩家端拿到「已启用 + 零通道」的破不变量)。
 *
 * **合同费率走「放松管控」闸(T10d,D-538)**,而这个文件**不 import 那道闸**:闸的实现连着审批执行链,
 * 一直通到记账执行层 —— 而对账复核(`fiatRecon.ts` → 查单 → 本文件)的 import 闭包不许到达那里
 * (`test/reconExceptionImportGuard.test.ts`),静态引入还会绕回 `deposits.ts` 撞上模块初始化顺序(实撞)。
 * 所以这里只出「计划」,由后台保存接口把 `mutate` 交给 `saveTenantConfigWithRelaxGate` 执行;
 * 放行开关 `allowContractFeeChange` **只许**在那样执行的调用点传(守卫 `test/fiatFeeSpec.test.ts` 钉着唯一调用点)。
 * 不传的调用方(E2E 夹具)这次保存若会改合同费率 → 拒绝,不许成为绕过审批的后门。
 */
export function planSgpaySave(
  tenantId: string, input: SgpaySaveInput, opts: { allowContractFeeChange: boolean },
): SgpaySavePlan {
  const apiBase = input.apiBase.trim();
  const mid = input.mid.trim();
  if (apiBase) assertSafeOutboundUrl(apiBase); // ①(E2E 的本地 stub 逃生口在 sgpay.ts 出站处,不在这儿 —— 保存的必须是真域名形状)
  if (mid && !midOk(mid)) throw new FiatPayConfigError('商户 ID 只允许字母/数字/下划线/连字符');
  for (const c of input.channels) {
    if (!channelCodeOk(c.code)) throw new FiatPayConfigError(`通道编码「${c.code || '(空)'}」不合法`);
  }
  // 合同费率:页面输入 → 落库形状(换算只在这里做一次,口径在纯层 `sgpaySpec.parseContractFees`)。
  let parsedFees: Record<string, ContractFeeStored> | undefined;
  if (input.contractFees !== undefined) {
    const { fees, errors } = parseContractFees(input.contractFees);
    if (errors.length) throw new FiatPayConfigError(errors.join(';'));
    parsedFees = fees;
  }

  // ② mid 全平台唯一。检查在本租户行锁窗口内做 + 提交后复查兜底:
  // updateTenantConfig 的 FOR UPDATE 只锁本租户行,两个租户同毫秒各自保存同一 mid
  // 的窗口理论上仍在 —— 提交后的复查会把撞上的那次暴露出来(见 `afterCommit`)。
  const dupWhere = { id: { not: tenantId } };
  async function midTakenByOther(): Promise<string | null> {
    if (!mid) return null;
    // Tenant 表本身没有 tenantId 列(它就是租户表),不在 tenantScopeGuard 扫描面内;
    // 这是平台级唯一性检查,天然跨租户。
    const rows = await prisma.tenant.findMany({ where: dupWhere, select: { id: true, name: true, config: true } });
    const hit = rows.find((r) => {
      const other = ((r.config as Record<string, unknown> | null)?.fiatPay as Record<string, unknown> | undefined)?.sgpay as SgpayStored | undefined;
      return (other?.mid ?? '').trim() === mid;
    });
    return hit ? hit.name : null;
  }

  const sensitiveChanged: string[] = [];
  let contractFeesBefore: Record<string, ContractFeeStored> = {};
  let contractFeesRequested: Record<string, ContractFeeStored> = {};
  const mutate = async (cfg: Record<string, unknown>) => {
    const fiatPay = ((cfg.fiatPay as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const prev = (fiatPay.sgpay ?? {}) as SgpayStored;
    contractFeesBefore = readContractFees(prev.contractFees);
    contractFeesRequested = parsedFees ?? contractFeesBefore;
    if (!opts.allowContractFeeChange && contractFeesCanonical(contractFeesBefore) !== contractFeesCanonical(contractFeesRequested)) {
      throw new FiatPayConfigError('合同费率只能在后台「资金托管 · 法币支付」保存(修改要走放松管控审批)');
    }

    const taken = await midTakenByOther();
    if (taken) throw new FiatPayConfigError(`商户 ID「${mid}」已被租户「${taken}」使用 —— 两租户共用商户号会让资金混账、对账对不上任何一家`);

    // 牌价的时钟**只在值真的变了时**才重置(FP-07)。每次保存都刷的话,加个通道、
    // 换把密钥都会把它按回零 —— 这条信号会永远显示「刚更新」,而它存在的全部意义
    // 就是变旧。假的新鲜比没有信号更糟。
    const nextRateCny = input.rateCny.trim();
    const rateChanged = shouldBumpRateStamp(prev.rates?.CNY, nextRateCny); // 口径在纯层,有单测
    const next: SgpayStored = {
      enabled: input.enabled,
      apiBase,
      mid,
      apiKey: input.apiKey?.trim() ? encryptSecret(input.apiKey.trim()) : prev.apiKey,
      signKey: input.signKey?.trim() ? encryptSecret(input.signKey.trim()) : prev.signKey,
      rates: { ...(prev.rates ?? {}), CNY: nextRateCny },
      ratesUpdatedAt: rateChanged ? new Date().toISOString() : prev.ratesUpdatedAt,
      channels: input.channels,
      callbackIps: input.callbackIps.map((s) => s.trim()).filter(Boolean),
      // 空对象不落(「没配过」与「配成空」同一个有效值,不让审计多出一条 `未设 → {}`)。
      ...(Object.keys(contractFeesRequested).length > 0 ? { contractFees: contractFeesRequested } : {}),
    };

    if (next.enabled) { // ③
      const errs = sgpayEnableErrors({
        apiBase: next.apiBase ?? '', mid: next.mid ?? '',
        hasApiKey: !!next.apiKey, hasSignKey: !!next.signKey,
        rateCny: next.rates?.CNY, channels: next.channels ?? [],
      });
      if (errs.length) throw new FiatPayConfigError(`启用校验未过:${errs.join(';')}`);
    }

    sensitiveChanged.length = 0; // 锁内重试时不重复累加
    if ((prev.apiBase ?? '') !== (next.apiBase ?? '')) sensitiveChanged.push('api 域名');
    if (input.apiKey?.trim()) sensitiveChanged.push('API 密钥');
    if (input.signKey?.trim()) sensitiveChanged.push('签名密钥');

    fiatPay.sgpay = next as unknown as Record<string, unknown>;
    cfg.fiatPay = fiatPay;
  };

  // ② 的兜底复查(提交后):撞上并发保存的话在这里现形 —— 只告警不回滚,
  // 回滚会静默丢掉运营刚保存的其它字段,比一条明确的告警更糟。
  const afterCommit = async () => {
    const takenAfter = await midTakenByOther();
    if (takenAfter) {
      await sendToTenantOperators({
        tenantId, senderLabel: '法币支付',
        title: 'SGPay 商户 ID 撞号',
        body: `商户 ID「${mid}」与租户「${takenAfter}」重复(并发保存撞上)。两租户共用商户号会让资金混账,请立即改掉其中一方。`,
      }).catch(() => {});
    }
  };
  return { mutate, outcome: () => ({ sensitiveChanged: [...sensitiveChanged], contractFeesBefore, contractFeesRequested }), afterCommit };
}

/**
 * 直写保存(不经放松管控闸)。**只剩 E2E 夹具这样调**;后台保存接口走 `planSgpaySave` + 放松管控保存壳。
 * 这条路**不许改合同费率**(见 `planSgpaySave`)。返回:本次是否改了敏感项(域名/密钥),调用方据此发告警。
 */
export async function saveSgpayConfig(tenantId: string, input: SgpaySaveInput): Promise<{ sensitiveChanged: string[] }> {
  const plan = planSgpaySave(tenantId, input, { allowContractFeeChange: false });
  await updateTenantConfig(tenantId, plan.mutate);
  await plan.afterCommit();
  return { sensitiveChanged: plan.outcome().sensitiveChanged };
}

/**
 * 敏感变更告警(§3.1):域名/密钥变更 = 与出款密钥同级 —— 偷到 settings.manage
 * 改域名指向自建服务器,是从「配置权」到「印钞」的越权升级(轮询信任锚,PRD §7)。
 */
export async function alertSgpaySensitiveChange(tenantId: string, actorEmail: string, changed: string[]): Promise<void> {
  if (!changed.length) return;
  await sendToTenantOperators({
    tenantId, senderLabel: '法币支付',
    title: 'SGPay 敏感配置变更',
    body: `操作员 ${actorEmail} 修改了:${changed.join('、')}。若非本人操作,请立即停用 SGPay 并更换密钥 —— 域名被指向恶意服务器时,兜底轮询会按对方的应答入账。`,
  }).catch(() => {});
}
