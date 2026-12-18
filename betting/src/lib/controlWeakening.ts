import {
  MONEY_GATE_PATHS, moneyGateOf, providerLimitPaths, fmtValue,
  type Direction, type EffectiveContext, type Eff,
} from './configAudit';
import { approvalWeakenings } from './approvalSpec';

// 「放松管控」判定(战役「风控与审计整改」T13a,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
// **纯函数、无 IO、无 `server-only`。**
//
// ── 这是什么 ────────────────────────────────────────────────────────────────
// 「放松管控」= 把自动放行额度调高、把风控规则关掉、把审批人数调低……闸在防的那个人,手里就有关闸的开关。
// 要让这类改动能被单独拦下(进审批,T13b)或至少被单独标出来(审计里 `weakened`),
// 前提是有一个**说得清「什么算放松」的判定** —— 输入改前 / 改后两份 `tenant.config`,输出「放松了哪几项」。
//
// ── 口径只有这一份 ──────────────────────────────────────────────────────────
// · 每个资金闸在 `configAudit.ts` 的 `GATES` 里**必填放松方向与有效值取法**(类型层,不填编译不过);
//   风控规则 10 组按 `RiskRules` 的类型逐叶子登记;三方资金闸按 `TENANT_OVERRIDE_KEYS` 逐键登记;
//   审批配置的口径在 `approvalSpec.approvalWeakenings`(`isControlWeakened` 也只是调它)。
// · **按有效值比,不按原始 JSON 值比**:配置项是三态 —— 留空 / 缺失 / 非法 = 回退平台默认,`0` = 不限(上限类)/ 不要(审批类),
//   正数 = 该值。「未设 → 平台默认同值」不是放松(有效值没变);「未设 → 0」是放松(变成不限);`null` / 空串 / 非数字
//   不许被当成 `0`。有效值一律经各自的取值层(`fundsGateValues` / `withdrawalConfigSpec` / `riskRulesSpec` /
//   `referralConfig` / `checkinConfig` / `providerLimitsSpec`),这里**不另抄默认值**。
// · 不在范围:六合彩赔率与限额、托管国库 / 出款密钥(T13c);返水矩阵 / VIP 金额 / 推广比例 / 打码倍数 / 角色授权 /
//   支付商户配置(D-326 Q7,进 roadmap 任务池)。

/**
 * 一项被判为「放松」的改动。`before` / `after` 是那条路径在两份配置里的**原始值**(T13b 要拿「路径 → 改前值 → 改后值」
 * 做逐路径比对);`from` / `to` 是给人看的展示串(与审计里那一条同一个格式)。
 */
export interface WeakenedItem {
  path: string;
  label: string;
  dir: Direction;
  before: unknown;
  after: unknown;
  from: string;
  to: string;
  /** 为什么算放松(一句人话,不写 markdown)。 */
  why: string;
}

/** 有效值 a → b 是不是往「放松」的方向走。数值里 `Infinity` = 不限,天然是最大。 */
export function isLooser(dir: Direction, a: Eff, b: Eff): boolean {
  switch (dir) {
    case 'up': return typeof a === 'number' && typeof b === 'number' && b > a;
    case 'down': return typeof a === 'number' && typeof b === 'number' && b < a;
    case 'off': return a === true && b === false;
    case 'on': return a === false && b === true;
    case 'any': return a !== b;
  }
}

function whyOf(dir: Direction, from: string, to: string, after: Eff): string {
  switch (dir) {
    case 'up': return after === Infinity ? `上限被取消(不限):${from} → ${to}` : `上限调高:${from} → ${to}`;
    case 'down': return `下限 / 冷静期 / 费用 / 时间窗调低:${from} → ${to}`;
    case 'off': return `保护开关被关掉:${from} → ${to}`;
    case 'on': return `放行 / 发钱开关被打开:${from} → ${to}`;
    case 'any': return `这一项任何变化都按放松处理:${from} → ${to}`;
  }
}

/** 按路径取原始值(路径 = `flatten` 出来的点连接)。资金闸路径都没有带点的键。 */
function rawAt(cfg: Record<string, unknown> | null | undefined, path: string): unknown {
  let cur: unknown = cfg;
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function sameRaw(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * 改前 → 改后,放松了哪几项。**调用方拿完整的两份配置来,不要拿截断后的变更清单**
 * (`diffTenantConfig` 会截到 40 条,放松项在判定之前就被丢掉的话是漏判)。
 *
 * 取值算不出来(取值层抛错,例如一个不合法的美元金额)时:两份原始值不同就**按放松处理**并写明原因 ——
 * 判定在配置已经保存之后才跑,抛出去只会让一次成功的保存变成 500,而吞掉它就是「判不了也放行」(与 T07 同一条判据)。
 */
export function weakenedControls(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  ctx: EffectiveContext,
): WeakenedItem[] {
  const b = before ?? {};
  const a = after ?? {};
  const items: WeakenedItem[] = [];

  const paths = [...MONEY_GATE_PATHS, ...providerLimitPaths(b, a)];
  for (const path of paths) {
    const gate = moneyGateOf(path);
    if (!gate) continue;
    const rawBefore = rawAt(b, path);
    const rawAfter = rawAt(a, path);
    // 给人看的那一对。登记表可以覆盖(`display`)—— 审批摘要与审计要的东西不一样:
    // 国库地址那一项摘要只说「几个地址」,而审计要留下地址本身(见 `configAudit.GateSpec.display`)。
    const { from, to } = gate.display
      ? gate.display(rawBefore, rawAfter)
      : { from: fmtValue(rawBefore, gate.fmt, path), to: fmtValue(rawAfter, gate.fmt, path) };
    let effBefore: Eff;
    let effAfter: Eff;
    try {
      effBefore = gate.eff(b, ctx);
      effAfter = gate.eff(a, ctx);
    } catch {
      if (!sameRaw(rawBefore, rawAfter)) {
        items.push({
          path, label: gate.label, dir: gate.dir, before: rawBefore, after: rawAfter, from, to,
          why: `取值算不出有效值,按放松处理:${from} → ${to}`,
        });
      }
      continue;
    }
    if (isLooser(gate.dir, effBefore, effAfter)) {
      items.push({
        path, label: gate.label, dir: gate.dir, before: rawBefore, after: rawAfter, from, to,
        why: whyOf(gate.dir, from, to, effAfter),
      });
    }
  }

  items.push(...approvalWeakenings(b.approvals, a.approvals));
  return items.sort((x, y) => x.path.localeCompare(y.path));
}
