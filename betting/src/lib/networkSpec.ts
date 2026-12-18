// Single source of truth for crypto-network static facts. PURE module (no
// `server-only`, no env, no DB) so it can be imported by:
//   1) networks.ts   — layers env overrides on top (the runtime registry)
//   2) the admin 部署指南 API/page — renders the live spec table
//   3) docs/deployment-guide.gen.ts — regenerates the guide doc at prebuild
// Changing a chain/token/confirmation here updates code, the in-backoffice guide,
// AND the markdown doc — no drift.
import type { DepositNetwork } from '@prisma/client';

export type AddressFamily = 'EVM' | 'TRON';

// BIP44 account path per family; receiving address i = <account>/0/{i}.
export const DERIVATION_PATH: Record<AddressFamily, string> = {
  EVM: "m/44'/60'/0'",
  TRON: "m/44'/195'/0'",
};

/** 一条链上可以收的一种代币。合约与小数位都可以用 env 覆盖(见 `networks.ts`)。 */
export interface TokenSpec {
  symbol: string; // USDT | USDC | DAI
  standard: string; // TRC20 | ERC20
  /** env `TOKEN_CONTRACT_<envSuffix>_<symbol>` 覆盖;空串 = 这条链上这个币没配,不启用 */
  defaultContract: string;
  /** env `TOKEN_DECIMALS_<envSuffix>_<symbol>` 覆盖 */
  defaultDecimals: number;
  /**
   * 锚定美元的价格。**类型是字面量 `1`,不是 `number`** —— 这是 ADR-29 的编译期表达:
   * 只有 1:1 锚定的稳定币能登记成充值币种。想登记一个波动币,类型这一关就过不去,
   * 而不是等到有人发现「按写死的价每笔按过期价成交」。
   *
   * 汇率表(`rates.ts`)与充值币种白名单(`money.ts`)都从这里派生 ——
   * 此前它们是三张各自手写的清单,少一张什么都不会发生(2026-09-02 实撞:DAI 漏进
   * `CURRENCIES`,潜伏了一天没人知道)。
   */
  pegUsd: 1;
}

export interface NetworkSpec {
  network: DepositNetwork;
  label: string;
  family: AddressFamily;
  isTestnet: boolean;
  /**
   * 这条链上**收得了哪些代币**(2026-09-01 资金板块盘点 F7:一链一币 → 一链多币)。
   *
   * ── 改之前是什么样 ──────────────────────────────────────────────────────
   * 每条链只登记**一个**合约。以太坊只认 USDT —— 玩家把 USDC 转到以太坊的充值地址
   * (地址对、链对、只有币不同),扫链**连日志都不会去拉**,钱在我方可控地址上
   * 永远不入账、没有订单、没有告警,客服也查不到(盘点 F1 那个静默形态)。
   *
   * ── 顺序是承重的 ────────────────────────────────────────────────────────
   * **第一个是这条链的出款代币**(`payoutToken`)。按用户 2026-09-01 的口径:
   * **充值多币种,提现只 USDT** —— 所以出款侧仍然只认一个,而它就是这里的第一项。
   * 调换顺序会改变出款用哪个合约,`test/multiToken.test.ts` 钉住。
   */
  tokens: TokenSpec[];
  defaultConfirmations: number; // env CONFIRMATIONS_<envSuffix> overrides
  /**
   * 平均出块间隔(秒)。**用来把「回看多久」换算成「回看多少块」**。
   *
   * 为什么必须逐链登记(2026-08-31 资金板块盘点 #3):回溯扫描原来是一个写死的
   * 20 万块喂所有链 —— 以太坊 12 秒一块 ≈ 28 天,而 Arbitrum 0.25 秒一块 ≈ **14 小时**。
   * 那条功能存在的理由恰恰是「玩家超过 48 小时监听窗口之后才转账」,
   * 于是它在 Arbitrum 上**结构性地够不着自己要救的那批钱**,还反过来跟玩家说
   * 「没查到,请确认转账用的是同一条链、同一个地址」。
   * 写死一个块数必然对一半链是错的 —— 所以这里登记事实,策略在 `lookbackBlocks`。
   */
  defaultBlockSeconds: number;
  envSuffix: string; // TRON | ETH | ARB | ARBSEPOLIA | NILE
  defaultRpcBase?: string; // TRON family only: TronGrid base URL (mainnet vs Nile); env TRONGRID_URL_<envSuffix> overrides
  explorerTx: string;
  explorerAddress: string;
}

export const NETWORK_SPECS: Record<DepositNetwork, NetworkSpec> = {
  TRON: {
    network: 'TRON', label: 'Tron (TRC20)', family: 'TRON', isTestnet: false,
    tokens: [
      // 第一个 = 出款代币(提现只走 USDT)
      { symbol: 'USDT', standard: 'TRC20', defaultContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', defaultDecimals: 6, pegUsd: 1 },
      // USDD(2026-09-02 用户要求)。合约与小数位是**链上读回来的**,不是照抄:
      //   symbol=USDD · name=Usdd Stablecoin · decimals=18 · 流通量约 12.09 亿
      //
      // ⚠️ **USDD 有两个合约,symbol 都是 USDD、都是 18 位** ——
      // 我第一版填的是 `TPYmHEhy5n8TCEfYGqW2rPxsghSfzghPDn`(name=Decentralized USD),
      // 那是废弃的旧版,**流通量只有 711 万**;在用的是下面这个,12.09 亿。
      // 填错的后果不是报错,是**玩家转 USDD 过来我们不扫**(F1 那个静默形态)。
      // 链上核验按 symbol/decimals 分不出这两个 —— **分得出来的是流通量**,
      // 所以核验结果现在会把流通量一并报出来给人看规模。
      // ⚠️ **18 位** —— TRC20 上绝大多数是 6 位,USDD 是 18。这一位取错金额差一万亿倍。
      //
      // ⚠️⚠️ **它的锚定强度与 USDT/USDC/DAI 不是一个量级。** ADR-29 的理由是
      // 「1:1 是事实而非估值」,那句话对 USDT/USDC/DAI 成立(深度流动 + 可平价赎回);
      // 对 USDD 更接近「估值」—— 它历史上脱过锚。按 1:1 入账的敞口是**单向**的:
      // USDD 跌到 0.97 时,玩家用 0.97 买入、按 1.00 入账、再按平价提走 USDT,
      // 每轮套走 3%,而充值路径上没有任何东西检查价格。
      // 用户 2026-09-02 知情后仍要求支持;脱锚熔断作为未决项记在 CHANGELOG。
      { symbol: 'USDD', standard: 'TRC20', defaultContract: 'TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz', defaultDecimals: 18, pegUsd: 1 },
      // 2026-09-02 用户拍板:Tron 不收 USDC。
      // 波场上 USDT 占绝对多数,多挂一个币就多一份「玩家转了我们不扫」的面
      // —— 而 TRON 系的链上核验(平台代币目录那道闸)还没实现,配错了核不出来。
      // 真要加回来:平台后台「代币目录」里登记(TRON 目前会被那道闸显式拒绝,
      // 得先实现 TronGrid 侧的核验)。
    ],
    defaultConfirmations: 19, defaultBlockSeconds: 3,
    envSuffix: 'TRON', defaultRpcBase: 'https://api.trongrid.io',
    explorerTx: 'https://tronscan.org/#/transaction/', explorerAddress: 'https://tronscan.org/#/address/',
  },
  ETHEREUM: {
    network: 'ETHEREUM', label: 'Ethereum (ERC20)', family: 'EVM', isTestnet: false,
    tokens: [
      { symbol: 'USDT', standard: 'ERC20', defaultContract: '0xdAC17F958D2ee523a2206206994597C13D831ec7', defaultDecimals: 6, pegUsd: 1 },
      { symbol: 'USDC', standard: 'ERC20', defaultContract: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', defaultDecimals: 6, pegUsd: 1 },
      { symbol: 'DAI', standard: 'ERC20', defaultContract: '0x6B175474E89094C44Da98b954EedeAC495271d0F', defaultDecimals: 18, pegUsd: 1 },
    ],
    defaultConfirmations: 12, defaultBlockSeconds: 12,
    envSuffix: 'ETH',
    explorerTx: 'https://etherscan.io/tx/', explorerAddress: 'https://etherscan.io/address/',
  },
  ARBITRUM: {
    network: 'ARBITRUM', label: 'Arbitrum One', family: 'EVM', isTestnet: false,
    tokens: [
      // 2026-09-02 用户拍板:**Arbitrum One 只收 USDC**,去掉 USDT 与 DAI。
      //
      // ⚠️ 连带后果**用户已单独确认**(2026-09-02 再问一次:「Arbitrum 提现改成 USDC,是我要的」):
      // 出款代币 = 这条链的第一个币,所以 Arbitrum 上的**提现走 USDC**,
      // 不是 USDT —— 「提现只 USDT」那条口径在这条链上不成立。界面上按币逐行标了
      // 「充值 / 提现」两列,运营看得见。
      //
      // 被去掉的两个(链上都核过,将来要加回来直接用这两个地址):
      //   USDT 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9(6 位,链上 ticker 是 USD₮0)
      //   DAI  0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1(18 位,官方桥认的那个)
      { symbol: 'USDC', standard: 'ERC20', defaultContract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', defaultDecimals: 6, pegUsd: 1 },
    ],
    defaultConfirmations: 20, defaultBlockSeconds: 0.25,
    envSuffix: 'ARB',
    explorerTx: 'https://arbiscan.io/tx/', explorerAddress: 'https://arbiscan.io/address/',
  },
  ARBITRUM_SEPOLIA: {
    network: 'ARBITRUM_SEPOLIA', label: 'Arbitrum Sepolia (测试网)', family: 'EVM', isTestnet: true,
    // Arb Sepolia 没有官方 Tether,用 Circle 的测试 USDC 当出款代币(所以它排第一)
    tokens: [
      { symbol: 'USDC', standard: 'ERC20', defaultContract: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', defaultDecimals: 6, pegUsd: 1 },
    ],
    defaultConfirmations: 3, defaultBlockSeconds: 0.25,
    envSuffix: 'ARBSEPOLIA',
    explorerTx: 'https://sepolia.arbiscan.io/tx/', explorerAddress: 'https://sepolia.arbiscan.io/address/',
  },
  NILE: {
    // Tron Nile testnet. Contract lives here like every other chain's — see the
    // 2026-09-03 勘误 below for why it used to come from env instead.
    network: 'NILE', label: 'Tron Nile (测试网)', family: 'TRON', isTestnet: true,
    // ⚠️ **勘误(2026-09-03,用户拍板)**:原写「Nile 没有权威 USDT —— 运营自己部署或
    // 指定一个测试 TRC20(`TOKEN_CONTRACT_NILE`,默认空 = 这条链锁着)」。**前提是错的** ——
    // Nile 上就有那个权威的:下面这个地址链上合约名 `TetherToken`、symbol USDT、decimals 6
    // (2026-09-03 经 nile.trongrid.io 的 getcontract + decimals()/symbol() 读回来的,不是照抄)。
    // 此前 env 里配的是 `TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj` —— 也是 Nile 上一个
    // symbol=USDT、6 位的 TRC20(合约名就叫 `USDT`),**所以填错两侧都不报错**,
    // 只表现为「充值收不到 / 出款发的是另一种代币」(F1 那个静默形态)。
    //
    // 为什么搬回代码:合约地址**只有一个来源 = 这张链登记表**(2026-09-02 用户删掉后台
    // 「登记代币」时定的,见 schema 上 ChainToken 那三列的说明)。Nile 是当时全仓唯一的例外,
    // 而 env 的代价是「换台机器这条链就静默锁着」——空合约会被 networks.ts 直接剔除,零提示。
    // 同为测试网的 ARBITRUM_SEPOLIA 遇到同一个问题(没有官方 Tether)时选的正是写进代码这条路。
    // `TOKEN_CONTRACT_NILE` 仍然认,但降级成**纯覆盖**,不再是这条链能不能用的开关。
    tokens: [
      { symbol: 'USDT', standard: 'TRC20', defaultContract: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', defaultDecimals: 6, pegUsd: 1 },
    ],
    defaultConfirmations: 19, defaultBlockSeconds: 3,
    envSuffix: 'NILE', defaultRpcBase: 'https://nile.trongrid.io',
    explorerTx: 'https://nile.tronscan.org/#/transaction/', explorerAddress: 'https://nile.tronscan.org/#/address/',
  },
};

export const ALL_NETWORK_SPECS = Object.values(NETWORK_SPECS);

/**
 * 回溯扫描要往回翻多少块 —— **按时间算,再按块数封顶**。
 *
 * 两个约束方向相反,所以两个都要:
 *  · **按时间**:回看的意义是"覆盖玩家可能拖多久才转账",那是一个时间量,不是块数量;
 *  · **按块数封顶**:Arbitrum 0.25 秒一块,30 天 = 1000 万块 = 一千多次 `getLogs`,
 *    而这是**玩家点一下就触发**的接口,翻那么多次既超时又打爆节点配额。
 *
 * 所以返回值里带 `seconds`(这次**真的**回看了多久)—— 调用方必须把它说给玩家听。
 * 封顶之后 Arbitrum 只能回看约 28 小时,**这件事本身要讲出来**,不能让玩家以为
 * "查过了、没有" 就是 "钱没到"。
 */
export function lookbackBlocks(
  blockSeconds: number,
  opts: { days: number; maxBlocks: number },
): { blocks: number; seconds: number } {
  const wanted = Math.ceil((opts.days * 86_400) / Math.max(blockSeconds, 0.001));
  const blocks = Math.max(1, Math.min(wanted, Math.max(1, Math.floor(opts.maxBlocks))));
  return { blocks, seconds: Math.round(blocks * blockSeconds) };
}

/** 把「回看了多久」说成人话。玩家要能自己判断"我那笔是不是在这个范围里"。 */
export function humanizeLookback(seconds: number): string {
  if (seconds >= 86_400 * 2) return `${Math.floor(seconds / 86_400)} 天`;
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)} 小时`;
  return `${Math.max(1, Math.floor(seconds / 60))} 分钟`;
}

/**
 * 该链族支持不支持出款(提现打币)。
 *
 * **必须是穷尽 switch,不许写成 `() => true`**(2026-08-01 勘误):
 * 原来是恒真常量 —— 今天不算错(只有 EVM/TRON 两族且都支持),但**加第三个链族时会静默变错**:
 * 部署指南页的「出款」列直接用它渲染,新链族会无条件显示绿色「支持」,而实际出款根本没实现。
 * 更糟的是那张表的生成器注释写着「从代码事实派生,勿手写结论」—— 它派生的其实是一个常量。
 *
 * 写成穷尽 switch 之后,**新增 AddressFamily 会在这里编译不过**,逼一次显式决定。
 */
export function payoutSupported(family: AddressFamily): boolean {
  switch (family) {
    // M1 手工打款 / M2 signer 自动签发
    case 'EVM': return true;
    // TRC20:M1 手工或 Tron signer;confirm/probe 走 TronGrid 只读
    case 'TRON': return true;
  }
}

// Env vars the tenant's signer daemon (scripts/payout-signer.mjs) reads — documented in the guide.
export const SIGNER_ENV_VARS: { key: string; desc: string; secret?: boolean }[] = [
  { key: 'PAYOUT_BASE_URL', desc: '平台地址(默认 http://localhost:3000)' },
  { key: 'PAYOUT_TENANT', desc: '你的租户 slug' },
  { key: 'PAYOUT_SECRET', desc: '与后台「signer 鉴权密钥」一致', secret: true },
  { key: 'PAYOUT_PRIVATE_KEY', desc: '金库钱包私钥(真钱,仅此文件)', secret: true },
  { key: 'RPC_URL_ETH', desc: 'Ethereum 主网 RPC' },
  { key: 'RPC_URL_ARB', desc: 'Arbitrum One 主网 RPC' },
  { key: 'RPC_URL_ARBSEPOLIA', desc: 'Arb Sepolia 测试网 RPC' },
  { key: 'PAYOUT_INTERVAL_MS', desc: '轮询间隔毫秒(默认 15000)' },
  // Tron(TRC20 出款)—— 仅在租户开放 Tron 提现时需要:
  { key: 'PAYOUT_TRON_PRIVATE_KEY', desc: 'Tron 金库钱包私钥(64-hex,真钱,仅此文件)', secret: true },
  { key: 'TRONGRID_URL_TRON', desc: 'Tron 主网 TronGrid(默认 api.trongrid.io)' },
  { key: 'TRONGRID_URL_NILE', desc: 'Nile 测试网 TronGrid(默认 nile.trongrid.io)' },
  { key: 'TRONGRID_API_KEY', desc: 'TronGrid Pro key(可选)' },
  { key: 'PAYOUT_TRON_FEE_LIMIT_SUN', desc: '单笔能量烧币上限 sun(默认 100 TRX;质押能量优先消耗)' },
];

/**
 * 这套链注册表**实际会读取的全部 env 名字**。
 *
 * 存在的理由(2026-08-03 盘点):`networks.ts` 用模板字符串按链后缀拼 env
 * (合约地址 / 精度 / 确认数 / 各家节点地址),而配置清单的对账守卫只认字面的点号写法,
 * 于是这一整族**逃出了双向对账** —— 其中合约地址决定扫链把哪个代币当成真钱入账,
 * 是资损级开关。一个不会响的守卫比没有守卫更糟:它让人以为这块已经被盯着了。
 *
 * **为什么是函数而不是一张手抄表**:手抄的话,新增一条链时这里不会红,缺陷原样复发。
 * 这里从 `ALL_NETWORK_SPECS` 派生,新增链自动进入,守卫立刻要求补登记。
 *
 * **按 family 分叉是必须的**:EVM 链才有 RPC/Alchemy/Infura,TRON 链才有 TronGrid。
 * 不分叉的话会造出一堆永远不存在的组合(实测:笛卡尔积展开产出过 ALCHEMY_URL_TRON
 * 这种键),守卫就会因为「清单缺了不存在的东西」而恒红,最后被人关掉。
 */
export function perNetworkEnvKeys(): string[] {
  const keys: string[] = [];
  for (const s of ALL_NETWORK_SPECS) {
    keys.push(`TOKEN_CONTRACT_${s.envSuffix}`, `TOKEN_DECIMALS_${s.envSuffix}`, `CONFIRMATIONS_${s.envSuffix}`);
    if (s.family === 'EVM') {
      keys.push(`RPC_URL_${s.envSuffix}`, `ALCHEMY_URL_${s.envSuffix}`, `INFURA_URL_${s.envSuffix}`);
    } else {
      keys.push(`TRONGRID_URL_${s.envSuffix}`);
    }
  }
  // 无后缀的旧写法:`tronRpc()` 里作为主网兜底读它。它既不是字面的点号访问、
  // 也不带链后缀,**两种扫描都看不见** —— 不并进来的话,「清单有、代码不读」
  // 那条会把一个真在用的变量判成废项,催人删掉它。
  keys.push('TRONGRID_URL');
  return [...new Set(keys)].sort();
}

/**
 * 全部已登记的充值币种(按首次出现顺序去重)。
 *
 * `money.DEPOSIT_CURRENCIES` 与 `rates` 的稳定币汇率都从这里派生 —— 加币种只改上面的
 * `tokens`,另外两处自动跟上。改之前它们是三张手写清单,**少一张什么都不会发生**。
 * (仍需手写的只剩 `money.CURRENCIES` 的展示元信息 —— 名字和显示位数没法从链上推,
 *  由 `test/tokenRegistry.test.ts` 钉住「每个登记币种都有展示元信息」。)
 */
export const ALL_DEPOSIT_TOKENS: string[] = (() => {
  const seen: string[] = [];
  for (const spec of ALL_NETWORK_SPECS) {
    for (const t of spec.tokens) if (!seen.includes(t.symbol)) seen.push(t.symbol);
  }
  return seen;
})();
