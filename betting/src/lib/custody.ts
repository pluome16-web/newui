import 'server-only';
import { type Tenant, type DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { encryptSecret, decryptSecret } from './secretBox';
import { validateXpub, XpubError } from './hdWallet';
import { ALL_NETWORKS, familyOf, isNetworkAllowed, networkConfig, type AddressFamily } from './networks';
import { assertSafeOutboundUrl, assertTronRpcBase } from './outboundUrl';
import { updateTenantConfig } from './tenant';
import { minDepositUsdRawFromConfig } from './fundsGateValues';
import { isValidTronAddress } from './tronRead';

// Per-tenant self-custody (scheme T): the tenant supplies read-only xpubs (EVM +
// TRON), the platform derives addresses / watches / credits — no private key ever
// touches the platform. xpubs are stored encrypted in tenant.config.custody. Each
// family must pass an address-ownership handshake before its networks go live.

interface FamilyCustody {
  xpub: string; // encrypted (secretBox)
  address0: string; // index-0 address, shown for the ownership handshake
  verified: boolean; // handshake completed → networks may go live
}
export interface CustodyConfig {
  evm?: FamilyCustody;
  tron?: FamilyCustody;
  enabled?: DepositNetwork[]; // networks the tenant switched on
  rpc?: Partial<Record<DepositNetwork, string>>; // per-network RPC URL (encrypted; may embed API key)
  /**
   * 每条链**对外展示**哪几个币(2026-09-02)。不填/空 = 全都展示。
   *
   * ⚠️ **它只影响充值页展示,绝不影响扫链。** 扫链永远扫平台目录里这条链的全部币 ——
   * 只多不少。反过来做的后果是:租户取消勾选 USDC,玩家仍然可能转 USDC 过来
   * (地址是同一个,链上没人拦得住),而我们不扫 = 钱到了我方地址却零记录(F1 那个形态)。
   *
   * 也就是说,这个开关**只能减少"我们推荐你转什么"**,不能减少"我们认什么"。
   * 收到没勾选的币照样入账 —— 钱已经到了,拒收等于把玩家的钱变没。
   * (与「停用租户仍然入账在途充值」同一条口径。)
   */
  tokens?: Partial<Record<DepositNetwork, string[]>>;
  /**
   * 归集(2026-09-02 盘点 #9)。`alertUsd`:「待归集」超过这个金额就走告警通道提醒
   * (每日偿付能力核对顺带判,恢复自动清)。三态与最小充值金额同一套口径:
   * **不配 = 平台默认($1000)· 0 = 关闭提醒 · 有值 = 显式阈值**。
   */
  sweep?: { alertUsd?: number };
  tronApiKey?: string; // optional TronGrid API key (encrypted)
  /**
   * 第三方独立取数的 key(战役「对账优化」T7b,D-523)。**与上面的 `tronApiKey`
   * 是两码事** —— `tronApiKey` 是 TronGrid(同源节点)的 key,这两个是**独立数据源**
   * (TronScan / Etherscan)的 key,用来把对账事实换成"真正的第二个数据源",而不是
   * "拿自己的节点再查一遍"。两项都在资金托管页有输入框(TronScan 第①段、Etherscan 第②段,
   * 各自与读它的取数代码同批交付——假配置面禁令)。
   */
  tronScanApiKey?: string; // encrypted
  etherscanApiKey?: string; // encrypted
  payoutSecret?: string; // M2 signer auth secret (encrypted); authenticates the tenant's signer daemon
  /**
   * 国库地址(批五,2026-08-25 · 偿付能力的资产侧)。**明文存**:地址是公开信息
   * (链上本来就看得见),不是机密 —— 加密只会让"改了密钥后解不开"这类事故多一处。
   * · registered:租户选填登记(冷钱包/储备 —— 签名器够不到的那部分,资金大头常在这)
   * · observed:签名器自报(热钱包;私钥→地址在租户机器上算好,只传地址上来)
   */
  treasury?: {
    evm?: string[]; tron?: string[]; // 选填登记
    observedEvm?: string; observedTron?: string; observedAt?: string; // 签名器自报
  };
}

const FAMILY_KEY: Record<AddressFamily, 'evm' | 'tron'> = { EVM: 'evm', TRON: 'tron' };

function readCustody(tenant: Tenant): CustodyConfig {
  const cfg = (tenant.config as Record<string, unknown>) ?? {};
  return (cfg.custody as CustodyConfig) ?? {};
}

/**
 * 托管配置的**唯一写入口**:读改写整段在行锁内完成(2026-09-01 盘点 #2)。
 *
 * ⚠️ **回调收到的 `c` 是锁内刚读出来的**,不是调用方手里那份快照 —— 这一点是本函数
 * 存在的全部意义。此前的写法是「锁外读 → 改自己那一格 → 把整个 custody 对象传进来」,
 * 那样即使外层整包上了锁,**custody 内部仍然互相覆盖**:同时改「出款密钥」和「xpub」,
 * 后写的把前一个打回旧值,而页面显示保存成功。
 *
 * 换句话说:只把**写**搬进锁内是不够的,**读**也必须在锁内 ——
 * 与 `llm/config.ts` 曾经那句"必须重读当前 config"的错误互为镜像
 *(那是"重读了但没上锁",这是"上锁了但读在锁外")。
 *
 * 不依赖当前 config 的校验(xpub 格式、跨租户占用、地址合法性)**留在锁外**,
 * 缩短持锁时间;它们不参与读改写。
 */
async function patchCustody(tenantId: string, mutate: (c: CustodyConfig) => void): Promise<void> {
  await updateTenantConfig(tenantId, (cfg) => {
    const c = ((cfg.custody as CustodyConfig | undefined) ?? {}) as CustodyConfig;
    mutate(c);
    cfg.custody = c;
  });
}

// Decrypted xpub for server-side derivation. Never expose this to any client.
export function tenantXpub(tenant: Tenant, family: AddressFamily): string | null {
  const fc = readCustody(tenant)[FAMILY_KEY[family]];
  if (!fc?.xpub) return null;
  return decryptSecret(fc.xpub);
}

// Decrypted per-tenant RPC URL for the watcher (scheme T: tenant brings its own
// Infura/Alchemy/node). Returns null if unset → caller falls back to platform env.
/**
 * 解不开的密文**回落成"没配"**,不往上抛(2026-08-31 资金板块盘点 #27,用户拍板 a)。
 *
 * ── 为什么必须在这里收,而不是逐个调用点补 ────────────────────────────────
 * `decryptSecret` 认不出版本时**直接抛**,那是有意的设计(不许挨个钥匙猜着试,
 * 猜的话「钥匙配错了」会表现成「密文损坏」,把排查带去完全错误的方向)。问题不在它,
 * 在调用点:全仓 **10 处**写的都是 `tenantRpcUrl(...) || cfg.rpcUrl` ——
 * **抛出来就轮不到 `||`**,那个兜底从来没有机会执行。
 *
 * 于是一份坏密文的后果远超"这条链没配":玩家自助查询接口直接 500
 * (实机撞到过,报错只有一句「密文格式错误」,完全不指向「托管密钥换了」),
 * 而扫链、出款确认、偿付能力核对会一起降级或报错。
 * 逐个调用点补 try/catch 是"修一个是修一个",而且下一个调用点必然会忘。
 *
 * ── 回落不会变成静默 ──────────────────────────────────────────────────────
 * 坏密文本身已经有常驻信号:服务状况页的密文自检(`secretHealthSpec`)扫**整棵
 * 租户 config 树**,包括这里的 `custody.rpc.*` 与 `tronApiKey`,解不开就挂一条
 * danger 提醒并点名租户。所以这里的职责只是「别把整条链路带崩」,
 * 「有东西坏了」由那条提醒负责说 —— 两件事各归各。
 *
 * ⚠️ 这里**不报警**:本函数在扫链/出款确认的热路径上每轮都被调,
 * 在这里报一次就是每 15 秒一条,真信号会被自己淹掉。
 */
function decryptOrNull(enc: string | undefined): string | null {
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch {
    // 解不开 = 当作没配,让调用点的 `|| cfg.rpcUrl` 兜底生效。
    return null;
  }
}

/**
 * 这条链**展示给玩家**的币种(按平台目录的顺序)。没勾选过 = 全部。
 *
 * 勾了但那个币已经不在平台目录里(平台删了/停用了)→ 自动忽略,不报错:
 * 租户的勾选是"偏好",平台目录才是"事实",偏好指向一个不存在的东西时以事实为准。
 * 全被过滤空了也退回全部 —— 空列表 =「这条链一个币都不收」,而那和「没开这条链」
 * 长得一模一样(F1 那个形态)。
 */
export function tenantVisibleTokens(tenant: Tenant, network: DepositNetwork): string[] {
  // **平台停用的币先滤掉**(2026-09-02)。停用只影响「玩家选不选得到」——
  // 扫链、入账、归集、偿付能力全都照旧用 `networkConfig().tokens`(含停用的),
  // 因为充值地址是永久且公开的,停用之后老玩家照样会转过来。
  const all = networkConfig(network).tokens.filter((t) => t.depositEnabled).map((t) => t.symbol);
  const picked = readCustody(tenant).tokens?.[network];
  if (!picked || picked.length === 0) return all;
  const kept = all.filter((s) => picked.includes(s));
  return kept.length > 0 ? kept : all;
}

/** 设置某条链展示哪几个币。传空数组 = 恢复"全部展示"。 */
export async function setVisibleTokens(tenantId: string, network: DepositNetwork, symbols: string[]): Promise<void> {
  await patchCustody(tenantId, (c) => {
    const next = { ...(c.tokens ?? {}) };
    if (symbols.length === 0) delete next[network]; else next[network] = symbols;
    c.tokens = next;
  });
}

export function tenantRpcUrl(tenant: Tenant, network: DepositNetwork): string | null {
  return decryptOrNull(readCustody(tenant).rpc?.[network]);
}

// ── 待归集提醒阈值(2026-09-02 盘点 #9)────────────────────────────────────

/** 未显式配置时的平台默认(USD)。方向选「默认提醒」:钱堆在充值地址上是被盗面,静默是最坏形态。 */
export const DEFAULT_SWEEP_ALERT_USD = 1000;

/** 租户显式配过的阈值;没配过返回 null(界面三态用,与 `tenantMinDepositUsdRaw` 同一口径)。 */
export function sweepAlertUsdRaw(tenant: Tenant): number | null {
  const v = readCustody(tenant).sweep?.alertUsd;
  return typeof v === 'number' && v >= 0 ? v : null;
}

/** 生效阈值(USD)。0 = 关闭提醒。 */
export function sweepAlertUsd(tenant: Tenant): number {
  return sweepAlertUsdRaw(tenant) ?? DEFAULT_SWEEP_ALERT_USD;
}

/** 写阈值。**传 null = 清除该键**(回退平台默认),与其余额度闸的三态口径一致。 */
export async function setSweepAlertUsd(tenantId: string, usd: number | null): Promise<void> {
  await patchCustody(tenantId, (c) => {
    if (usd === null) delete c.sweep;
    else c.sweep = { ...(c.sweep ?? {}), alertUsd: usd };
  });
}
export function tenantTronApiKey(tenant: Tenant): string | null {
  return decryptOrNull(readCustody(tenant).tronApiKey);
}

// ── 第三方独立取数的 key 解析(战役「对账优化」T7b,D-523)────────────────────
//
// **全仓只有这一份解析函数**——取数层(`chainEvidence.ts` 选 TronScan、`chainEvidenceEvm.ts`
// 选 Etherscan)与资金托管页都调它,不许各自再判一遍优先级
// (合入清单第 6 条:两套并存的口径)。
//
// 优先级(D-523 第 1 条):**本租户 key > 平台环境变量 > 都没有则回落同源**。
// 解不开的密文按 `decryptOrNull` 惯例当"没配",不抛——与 `tronApiKey` /
// `tenantRpcUrl` 同一条纪律(坏密文的信号由服务状况页的密文自检负责说,
// 不在这条热路径上报警)。

export type ThirdPartyKeySource = 'tenant' | 'platform';
export interface ResolvedThirdPartyKey {
  key: string;
  origin: ThirdPartyKeySource;
}

function resolveThirdPartyKey(tenantEncrypted: string | undefined, envVarName: string): ResolvedThirdPartyKey | null {
  const tenantKey = decryptOrNull(tenantEncrypted);
  if (tenantKey) return { key: tenantKey, origin: 'tenant' };
  const platformKey = process.env[envVarName];
  if (platformKey) return { key: platformKey, origin: 'platform' };
  return null;
}

/** TronScan(TRON 链第三方数据源)的 key。env `TRONSCAN_API_KEY`。 */
export function tenantTronScanApiKey(tenant: Tenant): ResolvedThirdPartyKey | null {
  return resolveThirdPartyKey(readCustody(tenant).tronScanApiKey, 'TRONSCAN_API_KEY');
}

/** Etherscan(EVM 三条链共用的第三方数据源,读者 `chainEvidenceEvm.ts`)的 key。env `ETHERSCAN_API_KEY`。 */
export function tenantEtherscanApiKey(tenant: Tenant): ResolvedThirdPartyKey | null {
  return resolveThirdPartyKey(readCustody(tenant).etherscanApiKey, 'ETHERSCAN_API_KEY');
}

/** 写 TronScan key(空串 = 清除)。**只写不读**——页面/审计都不回显原文(任务卡 §1 第 7 条)。 */
export async function setTronScanApiKey(tenantId: string, key: string): Promise<void> {
  const trimmed = key.trim();
  await patchCustody(tenantId, (c) => {
    if (trimmed) c.tronScanApiKey = encryptSecret(trimmed);
    else delete c.tronScanApiKey;
  });
}

/** 写 Etherscan key(空串 = 清除)。**只写不读**;页面入口 = 资金托管页「Etherscan API Key」(T7b 第②段)。 */
export async function setEtherscanApiKey(tenantId: string, key: string): Promise<void> {
  const trimmed = key.trim();
  await patchCustody(tenantId, (c) => {
    if (trimmed) c.etherscanApiKey = encryptSecret(trimmed);
    else delete c.etherscanApiKey;
  });
}

function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    const tail = url.length >= 4 ? url.slice(-4) : '';
    return `${u.protocol}//${u.host}/…${tail}`;
  } catch {
    // 解出来了,但不是合法 URL —— 是**填错了内容**,不是密钥的问题。
    // 措辞必须与「读不出来」分开:两者的处置完全不同(一个重填内容,一个是密钥废了)。
    return '格式不像 URL';
  }
}

export function isFamilyVerified(tenant: Tenant, family: AddressFamily): boolean {
  return readCustody(tenant)[FAMILY_KEY[family]]?.verified === true;
}

// Minimum deposit (USD), tenant-configurable; falls back to env DEPOSIT_MIN_USD
// (default 1). Below this, an on-chain transfer is recorded but not credited.
export function tenantMinDepositUsd(tenant: Tenant): number {
  const raw = tenantMinDepositUsdRaw(tenant);
  return raw ?? platformDefaultMinDepositUsd();
}

/**
 * 租户**显式配过**的最小充值金额;没配过返回 null。
 *
 * 与 `tenantMinDepositUsd` 分开是因为界面要能区分三态:
 * **留空(null)= 回退平台默认 · 0 = 不设下限 · 有值 = 显式下限**。
 * 只有归一后的那个数时,「配了 0」和「没配过、而平台默认恰好是 0」长得一模一样,
 * 于是界面只能二选一:要么不给"留空"这一档,要么把回退悄悄写死成一个数。
 * 2026-08-31 补这一档,是因为「系统配置 → 风险与额度」里那个**重复的**输入框
 * (同一个 `config.deposit.minUsd`、两个页面两个保存按钮)被删掉时,
 * 它带着"留空 = 平台默认"这个能力 —— 拆页丢能力不是瘦身是截肢。
 *
 * ⚠️ **判据本体在纯层 `fundsGateValues.minDepositUsdRawFromConfig`**(2026-09-19 T13c):
 * 「放松管控」判定按有效值比,必须与这道闸读同一段代码。T13a 因为不许碰本文件,先在纯层抄了一份
 * 并用一张输入表对拍;本单把这里改成调它,那条对拍随之退休(守卫退休条款 ①:两份已经只剩一份)。
 */
export function tenantMinDepositUsdRaw(tenant: Tenant): number | null {
  return minDepositUsdRawFromConfig(tenant.config);
}

/** 未配置时的回退值(env `DEPOSIT_MIN_USD`,未设则 1)。**只有服务端读得到 env** —— 所以它要随 view 下发,界面不许自己写死一个 $1(改过 env 的实例上那句提示会说谎)。 */
export function platformDefaultMinDepositUsd(): number {
  const env = Number(process.env.DEPOSIT_MIN_USD ?? '1');
  return Number.isFinite(env) && env >= 0 ? env : 1;
}

/**
 * 最小充值金额的改动(作用在**整份**租户配置上 —— 它住在 `deposit.minUsd`,不在 `custody` 子树里)。
 * **传 null = 删掉那个键**(回退平台默认),与其余额度闸的三态口径一致。
 */
export function minDepositMutation(usd: number | null): (cfg: Record<string, unknown>) => void {
  return (cfg) => {
    const dep = { ...((cfg.deposit as Record<string, unknown>) ?? {}) };
    if (usd === null) delete dep.minUsd;
    else dep.minUsd = usd;
    if (Object.keys(dep).length === 0) delete cfg.deposit;
    else cfg.deposit = dep;
  };
}

/** 写最小充值金额。**传 null = 清除该键**(回退平台默认),与其余额度闸的三态口径一致。 */
export async function setMinDepositUsd(tenantId: string, usd: number | null): Promise<void> {
  // **走 `updateTenantConfig`**(2026-08-31 改):`Tenant.config` 是一个整包 jsonb,
  // 有多个互不知情的写者。这里原来是事务外「读 → spread → 整包写」,与任意另一个写者
  // 交错就会把对方刚写的键静默抹掉(审查 #224 的原始形态)。
  await updateTenantConfig(tenantId, minDepositMutation(usd));
}

/** 出款模式的改动(住在 `withdrawal.payoutMode`)。托管页是**唯一写入方**,提现规则页已把这个键剔掉。 */
export function payoutModeMutation(mode: 'AUTO' | 'MANUAL'): (cfg: Record<string, unknown>) => void {
  return (cfg) => {
    const w = { ...((cfg.withdrawal as Record<string, unknown>) ?? {}) };
    w.payoutMode = mode;
    cfg.withdrawal = w;
  };
}

// A network is live (deposit-able) iff: env gate allows it (testnet blocked in
// prod), tenant enabled it, its family passed the handshake, and its token contract
// is configured.
export function isNetworkLive(tenant: Tenant, network: DepositNetwork): boolean {
  if (!isNetworkAllowed(network)) return false;
  const custody = readCustody(tenant);
  if (!custody.enabled?.includes(network)) return false;
  if (!isFamilyVerified(tenant, familyOf(network))) return false;
  // 只要**有任意一个**代币配上了,这条链就收得了钱(2026-09-01 多代币)
  return networkConfig(network).tokens.length > 0;
}

export function liveNetworks(tenant: Tenant): DepositNetwork[] {
  return ALL_NETWORKS.filter((n) => isNetworkLive(tenant, n));
}

// Strip custody material (encrypted xpub / RPC / tronApiKey / payoutSecret) from a
// tenant config before echoing it in any API response. Custody state is only ever
// served through custodyView(); raw ciphertext must never leave the server.
export function configWithoutCustody(config: unknown): Record<string, unknown> {
  const { custody: _custody, ...rest } = (config ?? {}) as Record<string, unknown>;
  return rest;
}

// Safe view for admin UI — never returns the xpub or full RPC URL (RPC may embed
// an API key); RPC is shown masked (host + last 4 chars).
/**
 * **`readable` 是 2026-08-31 加的,别去掉。**
 *
 * 改之前:解密失败与「解出来不是合法 URL」都 catch 成同一个词「已配置」,
 * 于是**「配了且好使」和「配了但已经废了」在界面上长得几乎一样**。
 * 当天实测就靠它误导了一轮 —— 生产 6 条密文早已解不开,而托管页看着一切正常。
 * 加密配置的失败是静默的,界面是运营唯一能看见它的地方,所以这里必须分得出来。
 */
export function custodyView(tenant: Tenant) {
  const c = readCustody(tenant);
  const fam = (fc?: FamilyCustody) => {
    // xpub 本身**绝不回显**,但要**试解一次** —— 它读不出来时新玩家申请充值地址会失败,
    // 而那是这一页最承重的一项,不能只报「已配置」。
    let readable = true;
    if (fc?.xpub) { try { decryptSecret(fc.xpub); } catch { readable = false; } }
    return { configured: !!fc?.xpub, verified: !!fc?.verified, address0: fc?.address0 ?? null, readable };
  };
  const rpc: Partial<Record<DepositNetwork, { configured: boolean; masked: string; readable: boolean }>> = {};
  for (const [net, enc] of Object.entries(c.rpc ?? {})) {
    if (!enc) continue;
    try {
      rpc[net as DepositNetwork] = { configured: true, masked: maskUrl(decryptSecret(enc)), readable: true };
    } catch {
      // 只有这一条是「解不开」。`maskUrl` 自己那个 catch(解开了但不是合法 URL)
      // 仍然算 readable —— 那是填错了内容,不是密钥出了问题,两者该分开说。
      rpc[net as DepositNetwork] = { configured: true, masked: '读不出来', readable: false };
    }
  }
  return {
    evm: fam(c.evm),
    tron: fam(c.tron),
    enabled: c.enabled ?? [],
    rpc,
    tronApiKeySet: !!c.tronApiKey,
    // 第三方独立取数 key 的三态(战役「对账优化」T7b,D-523 第 9 条)——
    // `tenantSet` = 本租户是否存过值(不代表读得出来);`origin` = 这一刻真正解析出的来源,
    // `null` = 两边都没有(回落同源)。**不回显任何字符**,只给布尔与来源标签。
    tronScanApiKeySet: !!c.tronScanApiKey,
    tronScanApiKeyOrigin: tenantTronScanApiKey(tenant)?.origin ?? null,
    etherscanApiKeySet: !!c.etherscanApiKey,
    etherscanApiKeyOrigin: tenantEtherscanApiKey(tenant)?.origin ?? null,
    payoutSecretSet: !!c.payoutSecret,
    treasury: {
      evm: c.treasury?.evm ?? [], tron: c.treasury?.tron ?? [],
      observedEvm: c.treasury?.observedEvm ?? null, observedTron: c.treasury?.observedTron ?? null,
      observedAt: c.treasury?.observedAt ?? null,
    },
    minDepositUsd: tenantMinDepositUsd(tenant),
    // 三态所需:显式配过的原值(没配过 = null)+ 平台默认(env,只有服务端读得到)。
    minDepositUsdRaw: tenantMinDepositUsdRaw(tenant),
    minDepositUsdDefault: platformDefaultMinDepositUsd(),
    // 待归集提醒阈值(盘点 #9),三态同上。
    sweepAlertUsdRaw: sweepAlertUsdRaw(tenant),
    sweepAlertUsdDefault: DEFAULT_SWEEP_ALERT_USD,
    liveNetworks: liveNetworks(tenant),
  };
}

// Set/replace a family xpub. Validates it derives, stores encrypted, resets the
// handshake (verified=false) and returns the index-0 address for confirmation.
export async function setFamilyXpub(tenantId: string, family: AddressFamily, xpub: string): Promise<{ address0: string }> {
  const { address0 } = validateXpub(family, xpub); // throws XpubError if invalid

  // Reject cross-tenant xpub reuse: two tenants sharing a wallet would derive the
  // same addresses (commingled, unattributable on-chain) and collide on the global
  // (family, address) unique. Each tenant must use its OWN wallet.
  const clashCustody = await prisma.tenant.findFirst({
    where: { id: { not: tenantId }, config: { path: ['custody', FAMILY_KEY[family], 'address0'], equals: address0 } },
    select: { slug: true },
  });
  if (clashCustody) throw new XpubError(`该 xpub 已被租户「${clashCustody.slug}」使用,不可跨租户复用(每个租户需用独立钱包)`);
  const clashAddr = await prisma.depositAddress.findUnique({ where: { family_address: { family, address: address0 } } });
  if (clashAddr && clashAddr.tenantId !== tenantId) throw new XpubError('该 xpub 的派生地址已被其它租户占用,请使用独立钱包');

  await patchCustody(tenantId, (c) => {
    c[FAMILY_KEY[family]] = { xpub: encryptSecret(xpub), address0, verified: false };
  });
  return { address0 };
}

// Handshake: the tenant confirmed (in their own wallet) that address0 belongs to
// them → mark the family verified so its networks may go live.
export async function verifyFamily(tenantId: string, family: AddressFamily): Promise<void> {
  await patchCustody(tenantId, (c) => {
    const fc = c[FAMILY_KEY[family]];
    // 锁内判 —— 锁外读到"有 xpub"而锁内已被别人清掉的话,这里会把 verified 挂在空配置上
    if (!fc?.xpub) throw new Error('请先配置该家族的 xpub');
    fc.verified = true;
  });
}

export async function setEnabledNetworks(tenantId: string, networks: DepositNetwork[]): Promise<void> {
  const clean = networks.filter((n) => ALL_NETWORKS.includes(n));
  await patchCustody(tenantId, (c) => { c.enabled = clean; });
}

/**
 * 「开哪些链」+「每条链展示哪些币」**一次写完**(2026-09-02 界面合并)。
 *
 * 为什么合成一个动作而不是前端连发两个请求:那两件事在界面上已经并成一块,
 * 而分两次写会出现**只成功一半**的状态 —— 链开了但币种没存上、或者反过来。
 * 两次写还各自抢一次行锁,后一次会把前一次读到的快照覆盖掉(那正是盘点 #2 修过的形态)。
 *
 * 未启用的链上的币种选择**一并清掉**:留着它只会在下次开这条链时冒出一份
 * 谁也不记得设过的旧偏好。
 */
export async function setDepositChains(
  tenantId: string,
  networks: DepositNetwork[],
  tokens: Partial<Record<DepositNetwork, string[]>>,
): Promise<void> {
  const clean = networks.filter((n) => ALL_NETWORKS.includes(n));
  await patchCustody(tenantId, (c) => {
    c.enabled = clean;
    const next: Partial<Record<DepositNetwork, string[]>> = {};
    for (const n of clean) {
      const picked = tokens[n];
      // 空/未传 = 全部展示 —— 与 `tenantVisibleTokens` 的口径一致,不存一份等价名单
      //(存了的话平台以后加币,这个租户会莫名其妙看不到新币)。
      if (picked && picked.length > 0) next[n] = picked;
    }
    c.tokens = next;
  });
}

// Set/clear a per-network RPC URL (encrypted). Empty string clears it (→ falls
// back to the platform env RPC).
export async function setRpcUrl(tenantId: string, network: DepositNetwork, url: string): Promise<void> {
  if (!ALL_NETWORKS.includes(network)) throw new Error('未知网络');
  const trimmed = url.trim();
  // **出站地址闸**(2026-08-02 补):此前只校验 `http(s)://` 开头 —— 租户填
  // `http://169.254.169.254/…`(云元数据)或任意内网地址,扫链代码就会拿它去发请求,
  // 我方服务器成了他的内网探针。判定与大模型 base URL 共用一份(`outboundUrl.ts`),
  // 这是同一类问题的两处;各写各的必然漏掉其中一处。
  if (trimmed) assertSafeOutboundUrl(trimmed);
  // **TRON 族不收带路径的端点**(2026-09-03 实撞;判定在 outboundUrl.ts 纯层,单测真跑)。
  if (trimmed && familyOf(network) === 'TRON') assertTronRpcBase(trimmed);
  await patchCustody(tenantId, (c) => {
    const rpc = { ...(c.rpc ?? {}) };
    if (trimmed) rpc[network] = encryptSecret(trimmed);
    else delete rpc[network];
    c.rpc = rpc;
  });
}

export async function setTronApiKey(tenantId: string, key: string): Promise<void> {
  const trimmed = key.trim();
  await patchCustody(tenantId, (c) => {
    if (trimmed) c.tronApiKey = encryptSecret(trimmed);
    else delete c.tronApiKey;
  });
}

// M2 signer auth secret (encrypted). The tenant's signer daemon presents it to
// pull/claim payouts; the platform never holds the signing private key.
/**
 * 「放松管控」批准执行时:把审批单里存的**密文**解回明文,核一遍长度闸(复用下面那一份,不另写)。
 */
export function assertEncryptedPayoutSecretOk(enc: unknown): void {
  // 清除密钥(审批单里 after 是「未设」/ 空串)没有长度可核。
  if (typeof enc !== 'string' || enc === '') return;
  // **明文只在这一行里存在**:解出来只为核长度,既不返回也不记录。审批 payload / 审计 / 摘要里
  // 一律只有密文与「变了」这件事(PRD §3.3「出款密钥进审批单时存密文」)。
  assertPayoutSecretLength(decryptSecret(enc));
}

/**
 * 出款密钥的长度闸。**全仓唯一一份** —— 直接保存与「放松管控」批准执行都调它
 * (执行时解密出明文后再核一次:批准之间没人能改 payload,但长度是这把密钥的安全下限,
 * 只在提交那一侧判的话,以后多一条写入路径就会绕过去)。
 */
export function assertPayoutSecretLength(secret: string): void {
  // Enforce enough entropy that the online-throttled signer endpoint (WD-4) can't be
  // brute-forced. 24 chars ≈ 128 bits if random; operators should paste a generated value.
  if (secret && secret.length < 24) throw new Error('出款密钥至少 24 位(建议使用随机生成串)');
}

/**
 * 托管配置的一处改动 = 一个作用在 `CustodyConfig` 上的回调。
 *
 * **锁外校验产出它,锁内执行它** —— 「放松管控」要在**同一把租户配置行锁内**
 * 「读改前值 → 改 → 判放松 → 把放松项还原」,所以写入点不能再是各自调一次 `patchCustody`
 * (那是两把锁两次读改写,中间的那次判定看到的不是真正会被写进去的那一份)。
 */
export type CustodyMutation = (c: CustodyConfig) => void;

/** 在一份**已经锁住**的租户配置上应用一处托管改动。`patchCustody` 与放松管控入口共用它。 */
export function applyCustodyMutation(cfg: Record<string, unknown>, m: CustodyMutation): void {
  const c = ((cfg.custody as CustodyConfig | undefined) ?? {}) as CustodyConfig;
  m(c);
  cfg.custody = c;
}

/** 出款密钥的改动(校验 + 加密都在这里;空串 = 清除)。 */
export function payoutSecretMutation(secret: string): CustodyMutation {
  const trimmed = secret.trim();
  assertPayoutSecretLength(trimmed);
  return (c) => {
    if (trimmed) c.payoutSecret = encryptSecret(trimmed);
    else delete c.payoutSecret;
  };
}

// M2 signer auth secret (encrypted). The tenant's signer daemon presents it to
// pull/claim payouts; the platform never holds the signing private key.
export async function setPayoutSecret(tenantId: string, secret: string): Promise<void> {
  await patchCustody(tenantId, payoutSecretMutation(secret));
}
// ── 国库地址(偿付能力资产侧,批五)────────────────────────────────────────

const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/** 选填登记(冷钱包)。整组替换 —— 地址簿语义,不是追加。空数组 = 清空。 */
export async function setTreasuryAddresses(tenantId: string, family: AddressFamily, addresses: string[]): Promise<void> {
  await patchCustody(tenantId, await treasuryMutation(tenantId, family, addresses));
}

/**
 * 国库地址的改动(格式、去重、上限、「不许登记成本站充值地址 / 0 号派生地址」四道校验都在这里)。
 * 校验不依赖当前 config,留在锁外 —— 与 `patchCustody` 的口径一致。
 */
export async function treasuryMutation(tenantId: string, family: AddressFamily, addresses: string[]): Promise<CustodyMutation> {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of addresses) {
    const a = raw.trim();
    if (!a) continue;
    if (family === 'EVM') {
      if (!EVM_ADDR_RE.test(a)) throw new Error(`不是合法的 EVM 地址:${a}`);
    } else if (!isValidTronAddress(a)) {
      throw new Error(`不是合法的 Tron 地址:${a}`);
    }
    const key = family === 'EVM' ? a.toLowerCase() : a;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(a);
  }
  if (clean.length > 20) throw new Error('国库地址最多登记 20 个');
  // **国库不许登记成本租户的充值地址 / 0 号派生地址**(2026-09-03 审查 G4):
  // 归集与出款探针都以「国库集合」为口径 —— 登记了充值地址,归集进去的钱会被扫链
  // 当成给那个玩家的新充值(0 号地址是 ADR-44 里未来第一个玩家的充值地址,
  // 分配前不在 DepositAddress 表里,所以要单独对比 config 里的 address0)。
  // 此前只有页面文案「勿向此地址转账」—— 文案拦不住登记。
  for (const a of clean) {
    const hit = await prisma.depositAddress.findFirst({
      where: { family, address: family === 'EVM' ? { equals: a, mode: 'insensitive' } : a },
      select: { tenantId: true },
    });
    if (hit && hit.tenantId === tenantId) throw new Error(`不能把本站的充值地址登记为国库:${a}(归集进去会变成一笔玩家充值)`);
    const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
    const fc = t ? readCustody(t)[FAMILY_KEY[family]] : undefined;
    if (fc?.address0 && (family === 'EVM' ? fc.address0.toLowerCase() === a.toLowerCase() : fc.address0 === a)) {
      throw new Error(`不能把 0 号派生地址登记为国库:${a}(它是未来第一个玩家的充值地址)`);
    }
  }
  return (c) => {
    const t = { ...(c.treasury ?? {}) };
    if (family === 'EVM') t.evm = clean; else t.tron = clean;
    c.treasury = t;
  };
}

/**
 * 签名器自报的国库地址(每次领单轮询都带;**值变了才写库** —— 轮询是 10 秒级的,
 * 每次都写等于把 tenant.config 变成高频写点)。地址已在接口层校验过格式。
 */
export async function noteObservedTreasury(tenant: Tenant, obs: { evm?: string; tron?: string }): Promise<void> {
  // **锁外快速判**:轮询是 10 秒级的,绝大多数轮次什么都没变 —— 不该为此去抢行锁。
  // 拿的是调用方那份快照,可能略旧,代价只是"偶尔多进一次锁";锁内会再判一次。
  const changedFast = (o: CustodyConfig['treasury']) =>
    (obs.evm !== undefined && obs.evm.toLowerCase() !== ((o ?? {}).observedEvm ?? '').toLowerCase())
    || (obs.tron !== undefined && obs.tron !== ((o ?? {}).observedTron ?? ''));
  if (!changedFast(readCustody(tenant).treasury)) return;

  // **真正的判定与写入都在锁内**:此前这里拿锁外快照整体重建 custody 对象再写回,
  // 于是运营刚设的出款密钥会被 10 秒一次的轮询打回旧值(2026-09-01 盘点 #2)。
  await patchCustody(tenant.id, (c) => {
    const t = { ...(c.treasury ?? {}) };
    const evmChanged = obs.evm !== undefined && obs.evm.toLowerCase() !== (t.observedEvm ?? '').toLowerCase();
    const tronChanged = obs.tron !== undefined && obs.tron !== (t.observedTron ?? '');
    if (!evmChanged && !tronChanged) return; // 锁内复判:抢锁期间别人已经写过同一个值
    if (evmChanged) t.observedEvm = obs.evm;
    if (tronChanged) t.observedTron = obs.tron;
    t.observedAt = new Date().toISOString();
    c.treasury = t;
  });
}

/** 该租户全部已知国库地址(登记 ∪ 自报,按族去重)。偿付能力核对的资产地址集。 */
export function treasuryAddressSet(tenant: Tenant): { evm: string[]; tron: string[] } {
  const t = readCustody(tenant).treasury ?? {};
  const evm = new Map<string, string>();
  for (const a of [...(t.evm ?? []), ...(t.observedEvm ? [t.observedEvm] : [])]) evm.set(a.toLowerCase(), a);
  const tron = new Set<string>([...(t.tron ?? []), ...(t.observedTron ? [t.observedTron] : [])]);
  return { evm: [...evm.values()], tron: [...tron] };
}

export function tenantPayoutSecret(tenant: Tenant): string | null {
  const enc = readCustody(tenant).payoutSecret;
  return enc ? decryptSecret(enc) : null;
}
