import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeAudit, writePendingApprovalAudit, writeRejectionAudit } from '@/lib/audit';
import { ControlRelaxError, relaxSummaryText } from '@/lib/controlRelaxSpec';
import { contractFeesCanonical, contractFeeDisplay, type ContractFeeStored } from '@/lib/sgpaySpec';
import { clientIp } from '@/lib/clientIp';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { tenantById } from '@/lib/tenant';
import {
  sgpayView, planSgpaySave, alertSgpaySensitiveChange, sgpayRuntime, FiatPayConfigError,
} from '@/lib/fiatPay';
import { saveTenantConfigWithRelaxGate } from '@/lib/relaxGate';
import { sgpayQueryBalance } from '@/lib/sgpay';
import { SgpayHttpError } from '@/lib/sgpay';

// 租户级 SGPay 配置面(PRD §3.1)。settings.manage · 严格本租户;密钥永不回显。

async function view(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) throw new Error('租户不存在');
  return sgpayView(tenant);
}

export async function GET() {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    return jsonOk(await view(operator.tenantId ?? ''));
  } catch (e) {
    return handleError(e);
  }
}

const channelSchema = z.object({
  code: z.string().max(64),
  name: z.string().max(64),
  enabled: z.boolean(),
  minCny: z.string().max(16),
  maxCny: z.string().max(16),
  // 合同费率(T10d,D21):页面原样送字符串,换算只在服务端做一次(`sgpaySpec.parseContractFees`)。
  // **不存进 channels**(存到以 code 为键的 `contractFees`,见 fiatPay.ts),两格都空 = 这条子通道不配。
  feeRatePct: z.string().max(16).optional(),
  feeFixedCny: z.string().max(16).optional(),
});

/** 审计用:按 code 列出费率的展示值(不记任何密钥)。 */
function feesForAudit(fees: Record<string, ContractFeeStored>): Record<string, { ratePct: string; fixedCny: string }> {
  return Object.fromEntries(Object.keys(fees).sort().map((code) => [code, contractFeeDisplay(fees[code])]));
}

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    enabled: z.boolean(),
    apiBase: z.string().max(300),
    mid: z.string().max(64),
    apiKey: z.string().max(200).optional(), // 空/缺省 = 不改(密钥只替换不回显)
    signKey: z.string().max(200).optional(),
    rateCny: z.string().max(16),
    channels: z.array(channelSchema).max(20),
    callbackIps: z.array(z.string().max(64)).max(20),
  }),
  // 「测试连接」:调余额接口,顺带验证域名+两把密钥配对了(PRD §3.8 手段二)。
  z.object({ action: z.literal('testConnection') }),
]);

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('settings.manage', { tenantOnly: true });
    const tenantId = operator.tenantId ?? '';
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const d = parsed.data;

    if (d.action === 'testConnection') {
      const tenant = await tenantById(tenantId);
      const rt = tenant ? sgpayRuntime(tenant) : null;
      if (!rt) return jsonError('先保存并启用配置,再测试连接', 400);
      try {
        const res = await sgpayQueryBalance(rt);
        if (res.code !== 200 || !res.data) return jsonError(`SGPay 返回错误:${res.code} ${res.message}`, 400);
        return jsonOk({
          balance: String(res.data.balance ?? ''),
          availableBalance: String(res.data.available_balance ?? ''),
          checkedAt: new Date().toISOString(), // 展示要带「截至」
        });
      } catch (e) {
        if (e instanceof SgpayHttpError) return jsonError(`连不上 SGPay(${e.reason})—— 检查 api 域名与网络`, 400);
        throw e;
      }
    }

    // save
    // 页面没带合同费率那两格(旧页面 / 只改别的字段的调用方)= 这次不动合同费率;带了就整组按它重算。
    const feesSent = d.channels.some((c) => c.feeRatePct !== undefined || c.feeFixedCny !== undefined);
    try {
      // 整次保存经「放松管控」保存壳:闸开着时只有合同费率那一格(登记表里 SGPay 配置只有它是资金闸)
      // 转审批,其余字段照旧立即生效。`allowContractFeeChange: true` 只许在这样执行的地方传(见 fiatPay.planSgpaySave)。
      const plan = planSgpaySave(tenantId, {
        enabled: d.enabled, apiBase: d.apiBase, mid: d.mid,
        apiKey: d.apiKey, signKey: d.signKey,
        rateCny: d.rateCny,
        channels: d.channels.map(({ code, name, enabled, minCny, maxCny }) => ({ code, name, enabled, minCny, maxCny })),
        callbackIps: d.callbackIps,
        contractFees: feesSent ? d.channels.map((c) => ({ code: c.code, ratePct: c.feeRatePct ?? '', fixedCny: c.feeFixedCny ?? '' })) : undefined,
      }, { allowContractFeeChange: true });
      const relax = await saveTenantConfigWithRelaxGate({ tenantId, operator, mutate: plan.mutate });
      await plan.afterCommit();
      const { sensitiveChanged, contractFeesBefore, contractFeesRequested } = plan.outcome();
      const feesChanged = contractFeesCanonical(contractFeesBefore) !== contractFeesCanonical(contractFeesRequested);
      const pendingFees = !!relax.submitted && relax.pending.some((i) => i.path === 'fiatPay.sgpay.contractFees');
      await writeAudit({
        tenantId, actorLabel: operator.email,
        action: 'fiatpay.sgpay.save', targetType: 'tenant', targetId: tenantId,
        // 密钥本体绝不进审计;只记改没改。**不写 `relax.changes`**:那份是整个 sgpay 子树的叶子差异,
        // 签名密钥的密文路径末段不命中脱敏词形,会原样进审计。合同费率按 code 单独记改前 / 这次要的。
        metadata: {
          enabled: d.enabled, mid: d.mid, sensitiveChanged, channels: d.channels.map((c) => `${c.code}:${c.enabled ? 'on' : 'off'}`),
          ...(feesChanged
            ? {
                contractFees: { before: feesForAudit(contractFeesBefore), after: feesForAudit(contractFeesRequested), pendingApproval: pendingFees },
                weakened: true, weakenedPaths: ['fiatPay.sgpay.contractFees'], weakenedLabels: ['SGPay 合同费率'],
              }
            : {}),
        },
        ip: clientIp(req.headers) ?? undefined,
      });
      if (relax.submitted) {
        await writePendingApprovalAudit({
          tenantId, actorLabel: operator.email, action: 'fiatpay.sgpay.save', targetType: 'tenant', targetId: tenantId,
          approvalId: relax.submitted.id, requiredCount: relax.submitted.requiredCount,
          metadata: { weakened: true, weakenedPaths: relax.pending.map((i) => i.path), summary: relaxSummaryText(relax.pending) },
        });
      }
      // 域名/密钥变更 = 与出款密钥同级的敏感动作(轮询信任锚,PRD §7)→ 站内告警
      await alertSgpaySensitiveChange(tenantId, operator.email, sensitiveChanged);
      // 形状与托管页 / 租户配置保存一致 —— 页面用共用的 `notifyTenantSave` 说「已提交审批」(转审批时不说「已保存」)。
      return jsonOk({
        ...(await view(tenantId)),
        applied: relax.changes.map((c) => c.path),
        pendingApproval: relax.submitted
          ? {
              id: relax.submitted.id, requiredCount: relax.submitted.requiredCount, approverHint: relax.submitted.approverHint,
              items: relax.pending.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
            }
          : null,
      });
    } catch (e) {
      if (e instanceof ControlRelaxError) {
        // 撞在途单 / 没有提交权限:整次一格不写(抛在配置行锁内 = 事务回滚),被拒也留痕。
        await writeRejectionAudit({ tenantId, actorLabel: operator.email, action: 'fiatpay.sgpay.save', targetType: 'tenant', targetId: tenantId, reason: e.message });
        throw e;
      }
      if (e instanceof FiatPayConfigError) return jsonError(e.message, 400);
      if (e instanceof Error && /https|公网|账号密码/.test(e.message)) return jsonError(e.message, 400); // 出站闸的拒绝原因原样透出
      throw e;
    }
  } catch (e) {
    return handleError(e);
  }
}
