import type { OpsAlert } from './opsAlertSpec';

/**
 * **链上独立取数的请求预算与请求间隔 —— 唯一的读取点**(战役「对账优化」T7d,D-557)。
 * 无 IO、不带 `server-only`:`tronScanRate.ts`(无 server-only)与 IO 层都从这里取值,单测直接钉这里。
 *
 * ── 为什么要集中 ──────────────────────────────────────────────────────────
 * 改前四个预算各自 `Number(process.env.<键名> || 400)`:填成 `abc` 得到 `NaN`,而 `budget.remaining <= 0`
 * 对 `NaN` 恒为假 —— 预算闸形同虚设,一轮容量 `Math.min(NaN, …)` 也是 `NaN`,行为不可预期且零信号。
 * 两个第三方间隔(Etherscan 每 key 400ms、TronScan 全进程 1200ms)按免费档写死,升级付费套餐后
 * 只调大预算不调间隔 = 一轮跑得很久。现在六项统一在这里读、统一校验:
 *   · 不配 / 空串 → 默认值(与改前逐字相同);
 *   · 不是正整数 / 越界 → **回落默认值**,并由调用方(每小时的取数 sweep)发一条平台告警
 *     ({@link rateConfigAlert}),不许静默带着 `NaN` 跑。
 *
 * ── 为什么每次调用现读,不在模块加载时读成常量 ──────────────────────────────
 * 读一次 env 的成本可以忽略;现读让「改完重启进程」之外不存在第二种生效时机,也让 E2E 能在同一进程里
 * 对照「设 / 不设」。**读取必须写成 `process.env.<键名>` 字面形式**({@link chainEvidenceRateEnv}):部署清单守卫
 * (`test/deploymentConfig.test.ts`)按这个字面写法 grep「代码在读哪些 env」,写成动态键名它就看不见。
 *
 * ── 数值口径(上下限写在这一处)─────────────────────────────────────────────
 * 间隔下限 50ms:再小就等于不节流(同一 key 每秒 20 次以上),填出来多半是把「每秒次数」误填成了毫秒;
 * 上限 60000ms:一分钟一次已经慢到一轮扫不了几个地址,再大多半是单位填错(秒 × 1000 两次)。
 * 预算下限 1、上限 100000:十万次 × 50ms ≈ 83 分钟,已超过每小时一轮的节奏,再大没有意义。
 * 套餐与这些数的换算见 `docs/integrations.md`「链上独立取数」一节(不写任何具体套餐的价格与额度)。
 */

export interface RateConfigItem {
  /** `budget` = 每轮请求次数;`gap` = 两次请求之间的最小间隔(毫秒)。 */
  kind: 'budget' | 'gap';
  /** 不配 / 填错时用的值 —— 与改前写死的值逐字相同。 */
  fallback: number;
  min: number;
  max: number;
  /** 人话:它管什么(告警与文档用)。 */
  label: string;
}

const BUDGET_MIN = 1;
const BUDGET_MAX = 100_000;
const GAP_MIN_MS = 50;
const GAP_MAX_MS = 60_000;

export const CHAIN_EVIDENCE_RATE_ITEMS = {
  CHAIN_EVIDENCE_REQUEST_BUDGET: { kind: 'budget', fallback: 400, min: BUDGET_MIN, max: BUDGET_MAX, label: 'TRON 同源(TronGrid)每轮请求预算' },
  CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: { kind: 'budget', fallback: 400, min: BUDGET_MIN, max: BUDGET_MAX, label: 'TRON 第三方(TronScan)每轮请求预算' },
  EVM_CHAIN_EVIDENCE_REQUEST_BUDGET: { kind: 'budget', fallback: 400, min: BUDGET_MIN, max: BUDGET_MAX, label: 'EVM 同源(节点)每轮请求预算' },
  EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: { kind: 'budget', fallback: 400, min: BUDGET_MIN, max: BUDGET_MAX, label: 'EVM 第三方(Etherscan)每轮请求预算' },
  // Etherscan 文档 Free 档 3 次/秒,默认取 400ms(2.5 次/秒);每个 key 各算各的。
  ETHERSCAN_MIN_GAP_MS: { kind: 'gap', fallback: 400, min: GAP_MIN_MS, max: GAP_MAX_MS, label: 'Etherscan 每个 key 两次请求的最小间隔(毫秒)' },
  // TronScan 没找到能访问的官方限频文档,默认照抄同源 TronGrid 已验证过的 1200ms(见 `tronScanRate.ts` 头注);全进程共用。
  TRONSCAN_MIN_GAP_MS: { kind: 'gap', fallback: 1200, min: GAP_MIN_MS, max: GAP_MAX_MS, label: 'TronScan 全进程两次请求的最小间隔(毫秒)' },
} as const satisfies Record<string, RateConfigItem>;

export type ChainEvidenceRateKey = keyof typeof CHAIN_EVIDENCE_RATE_ITEMS;
export const CHAIN_EVIDENCE_RATE_KEYS = Object.keys(CHAIN_EVIDENCE_RATE_ITEMS) as ChainEvidenceRateKey[];

export interface RateConfigProblem {
  key: ChainEvidenceRateKey;
  /** 为什么不收(不回显原值:运维自己知道填了什么,原值也可能是误粘进来的别的东西)。 */
  reason: string;
  /** 实际用的值(= 默认值)。 */
  used: number;
}

export interface ChainEvidenceRateConfig {
  values: Record<ChainEvidenceRateKey, number>;
  /** 填了但不收的项;空数组 = 全部有效(含「没配、用默认」)。 */
  problems: RateConfigProblem[];
}

/** 只认十进制正整数写法(不认小数、正负号、科学计数、十六进制),前后空白忽略。 */
const INT_RE = /^[0-9]+$/;

/** 纯函数:原始字符串 → 生效值 + 不收的项。不配 / 空串 = 默认值,不算问题。 */
export function parseChainEvidenceRateConfig(raw: Partial<Record<ChainEvidenceRateKey, string | undefined>>): ChainEvidenceRateConfig {
  const values = {} as Record<ChainEvidenceRateKey, number>;
  const problems: RateConfigProblem[] = [];
  for (const key of CHAIN_EVIDENCE_RATE_KEYS) {
    const item: RateConfigItem = CHAIN_EVIDENCE_RATE_ITEMS[key];
    const text = (raw[key] ?? '').trim();
    if (text === '') { values[key] = item.fallback; continue; }
    const n = Number(text);
    let reason: string | null = null;
    if (!INT_RE.test(text)) reason = '不是正整数';
    else if (!Number.isSafeInteger(n) || n > item.max) reason = `大于上限 ${item.max}`;
    else if (n < item.min) reason = `小于下限 ${item.min}`;
    if (reason === null) { values[key] = n; continue; }
    values[key] = item.fallback;
    problems.push({ key, reason, used: item.fallback });
  }
  return { values, problems };
}

/** 六项的原始值 —— **逐项字面读 `process.env.<键名>`**(部署清单守卫按字面 grep,见文件头)。 */
export function chainEvidenceRateEnv(): Record<ChainEvidenceRateKey, string | undefined> {
  return {
    CHAIN_EVIDENCE_REQUEST_BUDGET: process.env.CHAIN_EVIDENCE_REQUEST_BUDGET,
    CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: process.env.CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET,
    EVM_CHAIN_EVIDENCE_REQUEST_BUDGET: process.env.EVM_CHAIN_EVIDENCE_REQUEST_BUDGET,
    EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: process.env.EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET,
    ETHERSCAN_MIN_GAP_MS: process.env.ETHERSCAN_MIN_GAP_MS,
    TRONSCAN_MIN_GAP_MS: process.env.TRONSCAN_MIN_GAP_MS,
  };
}

/** 当前进程的生效配置(每次现读)。 */
export function chainEvidenceRateConfig(): ChainEvidenceRateConfig {
  return parseChainEvidenceRateConfig(chainEvidenceRateEnv());
}

/** 取一项的生效值(填错已回落默认;告警由 sweep 统一发,这里不发)。 */
export function chainEvidenceRate(key: ChainEvidenceRateKey): number {
  return chainEvidenceRateConfig().values[key];
}

/** 告警锚:一件事一个 key(与 `opsAlert` 节流 / 恢复通知同一口径),六项共用这一条。 */
export const RATE_CONFIG_ALERT_KEY = 'chain-evidence-rate-config-invalid';

/**
 * 平台告警内容。`problems` 为空时也返回同一个 key 与标题(调用方用 `reportCondition(alert, failing)`
 * 发「恢复」时要用同一条)。
 */
export function rateConfigAlert(problems: readonly RateConfigProblem[]): OpsAlert {
  const detail = problems
    .map((p) => `${p.key}(${CHAIN_EVIDENCE_RATE_ITEMS[p.key].label}):${p.reason},已按默认 ${p.used} 运行`)
    .join(';');
  return {
    key: RATE_CONFIG_ALERT_KEY,
    severity: 'warn',
    title: '链上独立取数的预算 / 请求间隔配置无效,已按默认值运行',
    detail: detail ? `${detail}。改成正整数并重启进程后自动恢复;换算方法见 docs/integrations.md「链上独立取数」。` : '',
  };
}
