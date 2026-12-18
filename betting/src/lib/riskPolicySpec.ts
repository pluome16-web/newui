import {
  MONEY_GATE_PATHS, moneyGateOf, fmtValue,
  type Direction, type Eff, type EffectiveContext, type GateSpec,
} from './configAudit';
import { APPROVAL_ACTION_KEYS, actionLabel, isAlwaysOnAction, parseApprovalConfig, requiredFor } from './approvalSpec';
import {
  TENANT_LIMIT_PROVIDERS, TENANT_OVERRIDE_KEYS, type TenantOverrideFieldView, type TenantOverrideKey,
} from './providerLimitsSpec';
import { TENANT_MENUS, canSeeMenu, permissionLabel } from './permissions';

import {
  POLICY_GROUPS, type PolicyEntry, type PolicyGroupKey, type PolicyGroupView, type PolicyStatus, type RiskPolicyView,
} from './riskPolicyTypes';

// 展示层要用的类型与分组表住在零依赖叶子 `riskPolicyTypes.ts`(客户端组件不许引本文件 —— 它的闭包连着 `node:crypto`)。这里原样再导出,
// 判定层与测试照旧从本文件取。
export { POLICY_GROUPS };
export type { PolicyEntry, PolicyGroupKey, PolicyGroupView, PolicyStatus, RiskPolicyView };

// 「风控策略」只读总览页的**判定层**(战役「风控与审计整改」T41,D-358)。**纯函数、无 IO、无 `server-only`。**
//
// ── 这是什么 ────────────────────────────────────────────────────────────────
// 风控 / 限额 / 审批这些「关卡」散在后台十几个页面里。这一层把它们按业务流程摆成一张清单:
// 每道关卡此刻的**有效值**、**开着还是关着**、去哪个页面改。页面只读,改仍在原来的配置页。
//
// ── 条目清单不是手抄的 ──────────────────────────────────────────────────────
// 清单由 T13a 的登记表推出来:`configAudit.MONEY_GATE_PATHS`(资金闸 + 风控规则各叶子)、
// 三方资金闸(`TENANT_LIMIT_PROVIDERS` × `TENANT_OVERRIDE_KEYS`)、审批闸(总开关 + `APPROVAL_ACTION_KEYS` 各类)。
// 登记表里新加一道闸,这里自动多一行 —— 唯一要人补的是「它归哪个流程、去哪个页面」(`ROUTES`),
// 补漏了不会消失:落进「未归类」组,并且 `test/riskPolicySpec.test.ts` 会点名红。
// **手抄一份名单必然漂**:新加一道闸忘了加进总览,运营就再也看不到它。
//
// ── 「关着」「已放行」的判据(由方向登记表推导,不另立标准)──────────────────
// 「放松到极端」= 有效值已经处在**放松方向的极端**:
//   · `off`(保护开关)→ 值为假,记「关着」;
//   · `up`(上限 / 额度)→ 不限(配置里的 0,有效值 `Infinity`),记「关着」;
//   · `down`(下限 / 冷静期 / 时间窗)→ 0 或更小(关闭),记「关着」;
//   · `on`(放行开关)→ 值为真,记「已放行」(值写「开」,标签再写「关着」会自相矛盾);
//   · `any`(没有大小之分)→ 不判,只显示当前值,状态记「参考」。
// 其余为「开着」。**宁可少标红,也不能把没关的标成关着** —— 一页里凡是红的都必须是真放松了,红多了运营就不看了。
// 三处「不判」:取值算不出有效值(记参考,不猜);三方资金闸的负余额保护阈值(取值域 ≤ 0、越负越松、没有「关」这一档);
// **参考类小表 `REFERENCE_ONLY`**(指挥官裁定 Q1 = B:营销发钱开关与费用 / 最低额类按登记方向会判红,但它们不是风控关卡,
// 一个默认租户会因此满屏红;登记表没有「是不是风控闸」这一栏、也不许改,所以在这里另登记一张小表)。
//
// ── 有效值一律经各自的取值层,这里不抄默认值 ─────────────────────────────────
// 资金闸:`GateSpec.eff`(它内部调 `fundsGateValues` / `withdrawalConfigSpec` / `riskRulesSpec` / `referralConfig` /
// `checkinConfig` / `minigameConfig`);审批:`approvalSpec.parseApprovalConfig` + `requiredFor`;
// 三方资金闸:服务端按取值层算好的读侧视图(`tenantOverrideView`,含平台值与租户覆盖取更严之后的真实生效值)。

/**
 * 路径 → (流程分组, 去哪个页面改)。**先匹配到的生效**,所以更具体的写在前面。
 * 页面地址必须是租户菜单里真有的(`test/riskPolicySpec.test.ts` 逐条核),页面名与权限都从菜单取,不在这里再写一遍。
 * 依据(逐条读过各配置页):最小充值在「资金托管 · 充值」页;出款模式与国库地址、出款密钥在「资金托管」页;
 * 其余提现规则在「提现规则」页;投注 / 派彩上限、调额上限、人工入账上限、三方资金闸都在「资金限额」页。
 */
const ROUTES: readonly { test: RegExp; group: PolicyGroupKey; href: string }[] = [
  { test: /^deposit\.minUsd$/, group: 'deposit', href: '/admin/custody' },
  { test: /^deposit\.manualCreditMaxUsd$/, group: 'manual', href: '/admin/limits' },
  { test: /^recon\.reviewThresholdUsd$/, group: 'manual', href: '/admin/limits' },
  { test: /^adjustLimits\./, group: 'manual', href: '/admin/limits' },
  { test: /^gameLimits\./, group: 'gameExposure', href: '/admin/limits' },
  { test: /^providerLimits\./, group: 'provider', href: '/admin/limits' },
  { test: /^withdrawal\.payoutMode$/, group: 'withdrawal', href: '/admin/custody' },
  { test: /^withdrawal\./, group: 'withdrawal', href: '/admin/withdrawal-rules' },
  { test: /^custody\./, group: 'custody', href: '/admin/custody' },
  // SGPay 合同费率(T10d):配在「资金托管 · 法币支付」页的子通道表格里,归充值组(它核的是充值通道扣的手续费)。
  { test: /^fiatPay\.sgpay\.contractFees$/, group: 'deposit', href: '/admin/custody' },
  { test: /^risk\./, group: 'risk', href: '/admin/risk-rules' },
  { test: /^approvals\./, group: 'approval', href: '/admin/approvals' },
  { test: /^loyalty\.referral/, group: 'marketing', href: '/admin/referral-settings' },
  { test: /^checkinEnabled$/, group: 'marketing', href: '/admin/checkin' },
  { test: /^minigames\./, group: 'marketing', href: '/admin/minigames' },
  // 演示模式(2026-09-23):开着 = 本站任何访客都能免密进两个演示账号。归「风控规则」组、**不进 `REFERENCE_ONLY`** ——
  // 它不是营销发钱开关,开着就该在总览里标成「已放行」让人看见(误开在正式站是这个功能最大的风险,PRD §7)。
  { test: /^demoMode\./, group: 'risk', href: '/admin/demo-mode' },
];

/** 这条登记路径归哪个分组、去哪页。认不出返回 `undefined`(总览里会落进「未归类」,守卫会点名)。 */
export function policyRouteOf(path: string): { group: PolicyGroupKey; href: string } | undefined {
  const r = ROUTES.find((x) => x.test.test(path));
  return r ? { group: r.group, href: r.href } : undefined;
}

/**
 * **参考类小表**(指挥官裁定 T41 Q1 = B):这些登记表条目**照常列出、照常显示当前值,但状态一律记「参考」,不判红**。
 * 两类,各写清理由:
 *  · 营销发钱开关(签到 / 返佣 / 小游戏)—— 它们是功能开关,不是风控关卡:开着 = 这个活动在跑,不是「有一道闸没在拦」;
 *  · 费用 / 最低额类 `down`(费率、固定手续费、最低提现、最低充值、返佣最低领取额)—— 0 是「不收费 / 不设下限」,是经营选择,不是关掉一道保护。
 *    (最低充值金额在「资金限额」页的注释里就写明「不是风险闸,是经营参数」。)
 *
 * **这张表不是黑洞**:`test/riskPolicySpec.test.ts` 钉着 ① 每个键都必须真在登记表里(死键红)② 不许收进风控规则 / 审批 / 三方资金闸这几组
 * (那些才是真闸,不该被小表静默吞掉)③ 每个键都要写理由。登记表里新加的闸不会自动进这张表 —— 默认就是按方向判,新闸要想变成「参考」得有人来这里写一行并写理由。
 * 「关着 / 已放行」的判据本身不在这里(见 `verdictOf`),这里只回答「这一项算不算风控关卡」。
 */
export const REFERENCE_ONLY: Readonly<Record<string, string>> = {
  'loyalty.referralEnabled': '推广返佣开关是营销功能开关,不是风控关卡,只显示当前值',
  'checkinEnabled': '每日签到开关是营销功能开关,不是风控关卡,只显示当前值',
  'minigames.luckywheel': '幸运转盘开关是营销功能开关,不是风控关卡,只显示当前值',
  'minigames.chohan': '猜单双开关是营销功能开关,不是风控关卡,只显示当前值',
  'loyalty.referralMinClaimCents': '返佣最低领取额是经营参数(0 = 不设下限),不是风控关卡,只显示当前值',
  'withdrawal.feePercent': '提现费率是收费参数(0 = 不收),不是风控关卡,只显示当前值',
  'withdrawal.feeFixedUsd': '提现固定手续费是收费参数(0 = 不收),不是风控关卡,只显示当前值',
  'withdrawal.minUsd': '单笔最低提现是经营参数(0 = 不设下限),不是风控关卡,只显示当前值',
  'deposit.minUsd': '最小充值金额是经营参数(0 = 不设下限),不是风控关卡,只显示当前值',
};

/**
 * 有效值是不是处在**放松方向的极端**。`null` = 这个方向不判(`any`)。
 * 数值里 `Infinity` = 不限(上限类的 0 已由取值层映射成它)。
 */
export function isRelaxedExtreme(dir: Direction, eff: Eff): boolean | null {
  switch (dir) {
    case 'up': return eff === Infinity;
    case 'down': return typeof eff === 'number' && eff <= 0;
    case 'off': return eff === false;
    case 'on': return eff === true;
    case 'any': return null;
  }
}

/** 放松到极端时的说明(给 `why` 用)。`on` 方向的状态是「已放行」,其余是「关着」。 */
const RELAXED_WHY: Record<Exclude<Direction, 'any'>, string> = {
  up: '上限已取消(不限),这道关卡没有在拦',
  down: '已调到 0(关闭),这一项不再起作用',
  off: '保护开关是关着的,这道关卡没有在拦',
  on: '这是放行类开关,现在是打开的:这道关卡不再拦,直接放行',
};
const OPEN_WHY: Record<Exclude<Direction, 'any'>, string> = {
  up: '有具体的上限,还在拦',
  down: '设了具体的数值,还在起作用',
  off: '保护开关开着,在拦',
  on: '放行开关是关着的,没有直接放行',
};

/** 三方资金闸的读侧视图(`tenantProviderLimitsView` 的产出;页面从服务端传进来)。 */
export interface ProviderGateView {
  provider: string;
  fields: readonly TenantOverrideFieldView[];
}

export interface RiskPolicyInput {
  /** 当前租户的完整 `config`(只在服务端读,这一层的产出里不带任何配置原值,密钥类只说「已设置 / 未设置」)。 */
  config: Record<string, unknown> | null | undefined;
  ctx: EffectiveContext;
  /** 三方资金闸各家的读侧视图。缺一家 = 那几行记「参考」(不猜)。 */
  providerLimits?: readonly ProviderGateView[];
  /** 当前操作员的权限键(决定「去配置」能不能点)。 */
  permissions: readonly string[];
}

function accessOf(href: string | null, permissions: readonly string[]):
  { pageLabel: string; canOpen: boolean; blockedReason: string | null } {
  if (href === null) return { pageLabel: '—', canOpen: false, blockedReason: '这一项还没有登记对应的配置页' };
  const menu = TENANT_MENUS.find((m) => m.path === href);
  if (!menu) return { pageLabel: '—', canOpen: false, blockedReason: '找不到对应的配置页' };
  const canOpen = canSeeMenu(menu, permissions);
  return {
    pageLabel: menu.label,
    canOpen,
    // 权限的全称带一长串括号说明(「审批待办(批准 / 驳回他人提交的操作)」),提示里只要名字。
    blockedReason: canOpen ? null : `需要「${permissionLabel(menu.perm).replace(/[(（].*$/, '')}」权限才能打开「${menu.label}」页,请联系有权限的同事`,
  };
}

/** 当前值给人看的写法。有效值的单位取 `gate.effFmt ?? gate.fmt`(人工入账上限配置存美元、有效值是分,见 `GateSpec.effFmt`)。 */
function valueTextOf(gate: GateSpec, path: string, raw: unknown, eff: Eff): string {
  if (gate.display) {
    // `display` 是给「改前 → 改后」的摘要写的;把当前值同时当两边喂进去取一边。
    // 出款密钥那一项的 `from` 是空串哨兵(连密文都不给看)—— 这里只说有没有。
    const shown = gate.display(raw, raw).from;
    if (shown !== '') return shown;
    return raw === undefined || raw === null || raw === '' ? '未设置' : '已设置';
  }
  if (eff === Infinity) return '不限';
  // 脱敏的口径只在 `fmtValue` 一处(与审计同一个函数、同一个路径参数):布尔不脱敏、其余按路径末段词形脱敏。
  return fmtValue(eff, gate.effFmt ?? gate.fmt, path);
}

function verdictOf(dir: Direction, eff: Eff): { status: PolicyStatus; why: string } {
  // `any` 不判(`isRelaxedExtreme` 也返回 null);单独写一句是为了让类型收窄到其余四个方向。
  if (dir === 'any') return { status: 'info', why: '这一项没有大小之分,只显示当前值,不判开关' };
  if (isRelaxedExtreme(dir, eff) !== true) return { status: 'open', why: OPEN_WHY[dir] };
  return { status: dir === 'on' ? 'released' : 'closed', why: RELAXED_WHY[dir] };
}

/** 状态是不是「已放松到极端」(关着或已放行,都标红、都进汇总数)。 */
export function isRelaxedStatus(s: PolicyStatus): boolean {
  return s === 'closed' || s === 'released';
}

function entryOf(
  path: string, label: string, valueText: string, verdict: { status: PolicyStatus; why: string },
  permissions: readonly string[],
): PolicyEntry {
  const route = policyRouteOf(path);
  return { path, label, valueText, ...verdict, href: route?.href ?? null, ...accessOf(route?.href ?? null, permissions) };
}

/** 登记表里的资金闸 + 风控规则各叶子(`MONEY_GATE_PATHS`)。 */
function gateEntries(input: RiskPolicyInput): PolicyEntry[] {
  const cfg = (input.config ?? {}) as Record<string, unknown>;
  const out: PolicyEntry[] = [];
  for (const path of MONEY_GATE_PATHS) {
    const gate = moneyGateOf(path);
    if (!gate) continue;
    const raw = rawAt(cfg, path);
    let eff: Eff;
    try {
      eff = gate.eff(cfg, input.ctx);
    } catch {
      // 取值层抛错(例如一个不合法的美元金额):不猜。记参考,值写「—」,让运营去配置页核对。
      out.push(entryOf(path, gate.label, '—', { status: 'info', why: '有效值算不出来,不判开关,请到配置页核对这一项' }, input.permissions));
      continue;
    }
    const verdict = REFERENCE_ONLY[path] !== undefined
      ? { status: 'info' as const, why: REFERENCE_ONLY[path] }
      : verdictOf(gate.dir, eff);
    out.push(entryOf(path, gate.label, valueTextOf(gate, path, raw, eff), verdict, input.permissions));
  }
  return out;
}

/**
 * 三方资金闸:每家真读这三个值的供应商 × 三个键。
 * **用读侧视图里的「真实生效值」**(平台值与租户覆盖取更严之后的结果),不用登记表里那个只看租户一份的 `eff` ——
 * 后者是给放松判定「偏保守、宁可多标」用的,拿来显示会把「租户没配覆盖、走平台值」的正常状态标成关着。
 */
function providerEntries(input: RiskPolicyInput): PolicyEntry[] {
  const out: PolicyEntry[] = [];
  const views = new Map((input.providerLimits ?? []).map((v) => [v.provider, v]));
  for (const p of TENANT_LIMIT_PROVIDERS) {
    for (const key of TENANT_OVERRIDE_KEYS) {
      const path = `providerLimits.${p.key}.${key}`;
      const gate = moneyGateOf(path);
      if (!gate) continue;
      const field = views.get(p.key)?.fields.find((f) => f.key === key);
      if (!field) {
        out.push(entryOf(path, gate.label, '—', { status: 'info', why: '没取到这一项的生效值,不判开关' }, input.permissions));
        continue;
      }
      const cents = BigInt(field.effectiveCents);
      // 上限类:0 = 不限。阈值类(≤ 0)不做转换。
      const eff: Eff = NO_OFF_STATE.has(key) ? Number(cents) : cents === 0n ? Infinity : Number(cents);
      const shown = eff === Infinity ? '不限' : fmtValue(eff, gate.fmt, path);
      const verdict = NO_OFF_STATE.has(key)
        ? { status: 'info' as const, why: '负余额保护阈值越负越松,没有「关」这一档,只显示当前值,不判开关' }
        : verdictOf(gate.dir, eff);
      out.push(entryOf(path, gate.label, shown, verdict, input.permissions));
    }
  }
  return out;
}

/** 取值域是「≤ 0、越负越松」的键:没有「关掉」这一档(0 反而是最严),按方向判会把每一个值都标成关着。 */
const NO_OFF_STATE: ReadonlySet<TenantOverrideKey> = new Set<TenantOverrideKey>(['negativeBalanceThresholdCents']);

/** 审批闸:总开关 + 每一类操作所需人数。路径与文案对齐 `approvalSpec.approvalWeakenings`(单测逐条比对)。 */
function approvalEntries(input: RiskPolicyInput): PolicyEntry[] {
  const cfg = parseApprovalConfig(((input.config ?? {}) as Record<string, unknown>).approvals);
  const out: PolicyEntry[] = [];
  out.push(entryOf(
    'approvals.enabled', '审批闸总开关', cfg.enabled ? '开' : '关', verdictOf('off', cfg.enabled), input.permissions,
  ));
  for (const key of APPROVAL_ACTION_KEYS) {
    const path = `approvals.required.${key}`;
    const label = `${actionLabel(key)}所需审批人数`;
    const need = requiredFor(cfg, key);
    // 总开关关着时,普通类的有效人数都是 0 —— 这一点总开关那一行已经标红了,这里不重复标红
    // (与放松判定 `approvalWeakenings` 同一口径)。固定开启的那几类不读总开关,照常判。
    if (!cfg.enabled && !isAlwaysOnAction(key)) {
      // 文案(2026-09-21,战役「风控与审计整改」T-tw78 #38,文案改动、判定不动):原文「总开关
      // 关着,未生效」里的「关着」容易被读成「这一项的管控是关着的」,而这里说的其实是「配置项
      // 未打开,所以这一行不生效」——与「管控状态」列的「关着」是两件不同的事(见页面表头图例)。
      out.push(entryOf(path, label, '总开关未打开,本项暂不生效', {
        status: 'info', why: '审批闸总开关关着,这类操作都不需要审批;这一点已在「审批闸总开关」那一行标出,这里不重复标红',
      }, input.permissions));
      continue;
    }
    out.push(entryOf(path, label, need === 0 ? '不需要审批' : `${need} 人`, verdictOf('down', need), input.permissions));
  }
  return out;
}

/** 按点连接的路径取原始值(资金闸路径里没有带点的键)。只用来喂 `display` 与判「设没设过」。 */
function rawAt(cfg: Record<string, unknown>, path: string): unknown {
  let cur: unknown = cfg;
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * 总览:租户 `config` → 按业务流程分组的关卡清单。
 * 组内顺序 = 登记表顺序;空组不出现;认不出归属的条目落进「未归类」(不丢)。
 */
export function buildRiskPolicy(input: RiskPolicyInput): RiskPolicyView {
  const all = [...gateEntries(input), ...providerEntries(input), ...approvalEntries(input)];
  const groups: PolicyGroupView[] = [];
  for (const g of POLICY_GROUPS) {
    const entries = all.filter((e) => (policyRouteOf(e.path)?.group ?? 'other') === g.key);
    if (entries.length === 0) continue;
    groups.push({ key: g.key, label: g.label, entries, relaxed: entries.filter((e) => isRelaxedStatus(e.status)).length });
  }
  return {
    groups,
    total: all.length,
    relaxed: all.filter((e) => isRelaxedStatus(e.status)).length,
  };
}
