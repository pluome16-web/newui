import { z } from 'zod';
import type { Tenant } from '@prisma/client';
import {
  SCORE_KEYS, DEFAULT_WEIGHTS, DEFAULT_CUTS, weightsValid, cutsValid,
} from './scoringSpec';

// 客户评级的**租户配置**(PRD docs/prd/2026-09-14-advanced-scoring.md)。
// 纯层:zod + 默认值 + 从 Tenant.config.scoring 读 —— 与 `profileConfig.ts` 同一模式。
//
// 存取语义(照 profileConfig,不另发明):
//   保存 = 表单完整状态**整体覆盖**(不深合并,杜绝「半份配置」歧义);
//   config.scoring 缺失 = 全用代码默认(新租户零配置继承);
//   读侧防御 = safeParse 失败回退默认 + 返回 invalid 标记 —— 绝不让一份坏配置
//   停掉整个评级,也绝不静默(调用方把 invalid 计入服务状况)。
//
// ⚠️ **类型由 zod 推断(`z.infer`),不另写一份 interface**。
// 本项目为「schema 字段集与类型对不上」吃过一次亏:`admin/tenant` PUT 少声明了
// 三个键,而 `z.object()` 默认**剥掉未声明的键、不报错** —— 运营把「提现白名单」
// 和「新地址冷静期」打开了、界面也显示开着,保存时被静默丢弃,
// 两道防盗提币的闸一直是关的。推断出来的类型让这件事在结构上不可能发生。
//
// ⚠️ **写它只能经 `updateTenantConfig`**(锁内读、锁内写的回调式入口)。
// `Tenant.config` 是一个整包 jsonb,出款密钥/xpub/提现规则都住在里面;
// 在锁外读出子对象、改一格、再整包写回,会互相覆盖(见 money-and-ledger.md)。

const weightShape = Object.fromEntries(
  SCORE_KEYS.map((k) => [k, z.number().int().min(0).max(100)]),
) as Record<(typeof SCORE_KEYS)[number], z.ZodNumber>;

const WeightsSchema = z.object(weightShape).strict()
  .refine(weightsValid, { message: '七项权重必须都是非负整数,且合计为 100' });

const CutsSchema = z.object({
  l2: z.number().int().min(1).max(10000),
  l3: z.number().int().min(1).max(10000),
  l4: z.number().int().min(1).max(10000),
}).strict()
  .refine(cutsValid, { message: '档位线必须递增:L2 < L3 < L4,且都在 0..10000(分数 ×100)' });

export const ScoringConfigSchema = z.object({
  weights: WeightsSchema,
  cuts: CutsSchema,
}).strict();

export type ScoringConfig = z.infer<typeof ScoringConfigSchema>;

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: DEFAULT_WEIGHTS,
  cuts: DEFAULT_CUTS,
};

export interface ScoringConfigResult {
  config: ScoringConfig;
  /** true = 租户存的配置解析失败,已回退默认 —— 调用方必须计入服务状况,不许静默丢弃。 */
  invalid: boolean;
}

/** 读租户评级配置。缺失=默认;坏配置=回退默认 + invalid 标记。 */
export function scoringConfigOf(
  tenant: Pick<Tenant, 'config'> | null | undefined,
): ScoringConfigResult {
  const raw = (tenant?.config as Record<string, unknown> | null | undefined)?.scoring;
  if (raw == null) return { config: DEFAULT_SCORING_CONFIG, invalid: false };
  const parsed = ScoringConfigSchema.safeParse(raw);
  if (!parsed.success) return { config: DEFAULT_SCORING_CONFIG, invalid: true };
  return { config: parsed.data, invalid: false };
}
