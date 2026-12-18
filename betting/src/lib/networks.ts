import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { ALL_NETWORK_SPECS, DERIVATION_PATH, type AddressFamily } from './networkSpec';
import { mergeTokens } from './tokenRegistry';

export { DERIVATION_PATH };
export type { AddressFamily };

// Crypto deposit network registry. Each network declares its address family, the
// stablecoin token accepted on it {symbol, contract, decimals}, required
// confirmations and the RPC endpoint used by the watcher. Contracts/RPC/confirm
// counts are env-overridable so testnets and future tokens plug in without code.
//
// 🔴 Testnet value isolation: ARBITRUM_SEPOLIA is a testnet — free faucet tokens
// would otherwise credit real balance. It is excluded from availableNetworks() in
// production unless ALLOW_TESTNET_DEPOSITS=1 (staging only).

/** 一条链上可以收的一种代币(合约与小数位已应用 env 覆盖)。 */
export interface TokenConfig {
  symbol: string;
  standard: string;
  contract: string;
  decimals: number;
  /**
   * 玩家能不能**选它充值**。停用的币仍在本列表里 —— 扫链、入账、归集、偿付能力
   * 一律照旧,只是充值页不再列出它。见 `tokenRegistrySpec.mergeTokenRows` 的说明。
   */
  depositEnabled: boolean;
}

export interface NetworkConfig {
  network: DepositNetwork;
  label: string;
  family: AddressFamily;
  isTestnet: boolean;
  /**
   * 这条链上**收得了哪些代币**(2026-09-01 盘点 F7)。合约为空串的已被剔除 ——
   * 留在列表里等于让扫链去查一个不存在的合约。
   *
   * ⚠️ **充值走 `tokens`,出款走 `payoutToken`,不许混**:
   * 用户 2026-09-01 的口径是「充值多币种,提现只 USDT」。
   * 混用的形态是「玩家能充 DAI,而系统拿 DAI 的合约去发提现」——
   * 那是把玩家的 USDT 提现打成了别的币。
   */
  tokens: TokenConfig[];
  /**
   * 这条链的**出款代币** = `tokens` 的第一项。为空 = 这条链此刻不能出款。
   * 顺序是承重的,`test/multiToken.test.ts` 钉住。
   */
  payoutToken: TokenConfig | null;
  confirmations: number;
  /** 平均出块间隔(秒),回溯扫描按它把「回看多久」换成「回看多少块」。见 networkSpec。 */
  blockSeconds: number;
  rpcUrl: string; // EVM: JSON-RPC (Alchemy/Infura); TRON: TronGrid base URL
  explorerTx: string; // prefix for a tx link, '' if none
  explorerAddress: string; // prefix for an address link, '' if none
}

function env(key: string, fallback: string): string {
  const v = process.env[key];
  return v && v.trim() ? v.trim() : fallback;
}
// Provider-agnostic RPC URL: any JSON-RPC endpoint works (Alchemy / Infura / self-
// hosted). Checks generic RPC_URL_* first, then vendor-specific fallbacks.
function rpcEnv(suffix: string): string {
  return env(`RPC_URL_${suffix}`, env(`ALCHEMY_URL_${suffix}`, env(`INFURA_URL_${suffix}`, '')));
}
function envInt(key: string, fallback: number): number {
  const v = process.env[key];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}
// TRON base URL per network: TRONGRID_URL_<suffix> overrides; the legacy suffix-less
// TRONGRID_URL is honored only for mainnet (back-compat), never for testnets like
// Nile (else a mainnet override would silently point Nile at mainnet).
function tronRpc(envSuffix: string, defaultBase: string): string {
  const perNetwork = env(`TRONGRID_URL_${envSuffix}`, '');
  if (perNetwork) return perNetwork;
  if (envSuffix === 'TRON') return env('TRONGRID_URL', defaultBase);
  return defaultBase;
}

// The runtime registry = static spec (networkSpec.ts, the single source of truth)
// + env overrides for contract/decimals/confirmations/RPC. Editing a chain's facts
// happens ONLY in networkSpec.ts, keeping code, the 部署指南 page, and the doc in sync.
const REGISTRY = Object.fromEntries(
  ALL_NETWORK_SPECS.map((s): [DepositNetwork, NetworkConfig] => [s.network, {
    network: s.network,
    label: s.label,
    family: s.family,
    isTestnet: s.isTestnet,
    // 每个代币各自可被 env 覆盖:`TOKEN_CONTRACT_<链>_<币>` / `TOKEN_DECIMALS_<链>_<币>`。
    // **兼容旧的不带币种后缀的写法**(`TOKEN_CONTRACT_NILE`)—— 它只作用于第一项
    // (出款代币),因为一链一币的年代那就是唯一的那一个。
    ...(() => {
      const tokens = s.tokens.map((t, i) => ({
        symbol: t.symbol,
        standard: t.standard,
        // 出厂默认一律可充值;要关掉某个币走平台代币目录(库),不改代码。
        depositEnabled: true,
        contract: env(`TOKEN_CONTRACT_${s.envSuffix}_${t.symbol}`,
          i === 0 ? env(`TOKEN_CONTRACT_${s.envSuffix}`, t.defaultContract) : t.defaultContract),
        decimals: envInt(`TOKEN_DECIMALS_${s.envSuffix}_${t.symbol}`,
          i === 0 ? envInt(`TOKEN_DECIMALS_${s.envSuffix}`, t.defaultDecimals) : t.defaultDecimals),
      // **合约为空的剔除** —— 留着等于让扫链去查一个不存在的合约。
      })).filter((t) => t.contract.length > 0);
      return { tokens, payoutToken: tokens[0] ?? null };
    })(),
    confirmations: envInt(`CONFIRMATIONS_${s.envSuffix}`, s.defaultConfirmations),
    blockSeconds: s.defaultBlockSeconds,
    rpcUrl: s.family === 'TRON'
      ? tronRpc(s.envSuffix, s.defaultRpcBase ?? 'https://api.trongrid.io')
      : rpcEnv(s.envSuffix),
    explorerTx: s.explorerTx,
    explorerAddress: s.explorerAddress,
  }]),
) as Record<DepositNetwork, NetworkConfig>;

export const ALL_NETWORKS = Object.keys(REGISTRY) as DepositNetwork[];

/**
 * 这条链此刻的配置。**三层**:代码出厂默认 → env 覆盖(合约/小数位)→ 库里的代币目录。
 *
 * 库里这条链有已启用**且已链上核过**的行 → 以库为准;否则退回出厂默认。
 * 退回而不是返回空,是因为空 =「这条链一个币都没配」,而那和「这条链没开」
 * 长得一模一样 —— 正是 F1 那个静默形态。**任何时候都不会比不接这张表更差。**
 *
 * 保持**同步**:42 处调用里有几处在纯判定层(`centralRecon`、`payoutProbe`),
 * 那一层无 IO 正是它们能被单测直接喂数据的原因。快照的加载与刷新在 `tokenRegistry.ts`。
 */
export function networkConfig(network: DepositNetwork): NetworkConfig {
  const base = REGISTRY[network];
  // **合并**出厂默认与库里的代币目录 —— 不是替换。替换的后果是「加个币」会把
  // 这条链原有的币从生效列表里挤掉,扫链随之停扫(F1 那个静默形态)。
  const tokens = mergeTokens(network, base.tokens);
  if (tokens === base.tokens) return base;
  return { ...base, tokens, payoutToken: tokens[0] ?? null };
}

/**
 * 这条链**不接代币目录**时的币种(代码出厂默认 + env 覆盖)。
 *
 * 平台代币目录页用它回答「这个币是被目录改过的,还是原样」——
 * 拿代码里的原始默认去比会把 **env 覆盖**误标成「目录改过」(比如 NILE 的合约就来自 env)。
 */
export function factoryTokens(network: DepositNetwork): TokenConfig[] {
  return REGISTRY[network].tokens;
}

export function familyOf(network: DepositNetwork): AddressFamily {
  return REGISTRY[network].family;
}

// True in real production where testnet value must be blocked.
export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' && process.env.ALLOW_TESTNET_DEPOSITS !== '1';
}

// Whether a network may be used at all (testnet blocked in production).
export function isNetworkAllowed(network: DepositNetwork): boolean {
  const cfg = REGISTRY[network];
  if (cfg.isTestnet && isProductionRuntime()) return false;
  return true;
}

// Networks selectable for deposit: allowed by env gate AND token contract set.
export function availableNetworks(): NetworkConfig[] {
  return ALL_NETWORKS.map((n) => REGISTRY[n]).filter(
    // 一个已配代币都没有 = 这条链此刻收不了钱(2026-09-01 多代币)
    (c) => isNetworkAllowed(c.network) && c.tokens.length > 0,
  );
}

// `usdCentsFromBaseUnits` 已搬到 `fundsMath.ts`(2026-08-10):本文件带 `server-only`,
// 留在这里的金额换算单测一行都跑不到。从那里 import。
