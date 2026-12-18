import 'server-only';
import crypto from 'node:crypto';
import { prisma } from './prisma';
import { MASKED_DISABLE_REASON } from './gameStateSpec';
import { providerGamesAvailable } from './deploymentMode';
import { providerGameCode } from './providerCapabilities';
import { launchTokenExpiresAt } from './providerTokenSpec';

// Helpers for third-party (seamless-wallet) provider games: a synced catalog and
// short-lived launch tokens, so the platform-allow -> tenant-publish ->
// player-visible chain has provider games to flow through.

// 票期的判定搬进纯层 `providerTokenSpec.ts`(2026-09-06,T10)—— 本文件带 `server-only`,
// 常量留在这里的话「票期算得对不对」永远没有断言(纪律 ②ᶜ)。

// ── 平台游戏码前缀:唯一事实源是 `providerCapabilities.PROVIDER_CAPS[*].codePrefix` ──────────
// 2026-09-04(task-13)之前 cgCode / ehCode 各自写死 `cg:` / `eh:`,与能力表是第二份
// 同样的知识。现在这两个函数只是**存量调用点的薄封装**(钱包适配器与 E2E 还在用),前缀不在这里。
// **接下一家不要再加一个 `xxCode`** —— 直接 `providerGameCode(XXX_PROVIDER, ext)`。

// ── cryptogame(第二家供应商,2026-07-25)────────────────────────────────────
// 12 款回合制加密指数游戏(对方手册 §1)。分类:指数对决/快节奏类 → crash(快开),
// 牌桌形态 → table(桌游)。externalCode 即对方 gameCode,回调与 launch 都用它。
export const CRYPTOGAME_PROVIDER = 'cryptogame';

// **这张表是「首次引入的种子」,不是名称的权威来源**(2026-07-31 用户拍板)。
// 名称以对方 `game/list` 为准,由 `syncUpstreamGames` 每 10 分钟跟随 —— 对方改名不再
// 需要我方改代码发版。所以 `syncCryptoGameCatalog` 只在**建行时**用这里的 name,
// 已存在的行不覆盖(覆盖的话,种子表会把同步好的新名字刷回旧名)。
//
// **`category` 例外:仍以我方为准。** 对方 2026-07-31 坦白其 `category` 目前所有游戏
// 都是 `arcade`。2026-08-17 用户拍板:12 款**全部归一级分类「加密指数」**(cryptoindex)——
// 该供应商从厂商厅提升为一级分类,展示与资金分组(返水/打码)一并迁移。
export const DEFAULT_CRYPTOGAME_GAMES: Array<{ externalCode: string; name: string; category: string }> = [
  { externalCode: 'sanguo', name: '三国争霸', category: 'cryptoindex' },
  { externalCode: 'allstarclash', name: '全明星大乱斗', category: 'cryptoindex' },
  { externalCode: 'indexroulette', name: '指数轮盘', category: 'cryptoindex' },
  { externalCode: 'cryptobaccarat', name: '加密百家乐', category: 'cryptoindex' },
  { externalCode: 'oneminparlay', name: '一分钟串关', category: 'cryptoindex' },
  { externalCode: 'digitcombo', name: '数字组合', category: 'cryptoindex' },
  { externalCode: 'dualchainclash', name: '双链对决', category: 'cryptoindex' },
  { externalCode: 'cryptopaigow', name: '加密牌九', category: 'cryptoindex' },
  { externalCode: 'cryptod10sicbo', name: '加密骰宝', category: 'cryptoindex' },
  { externalCode: 'dragontiger', name: '龙虎斗', category: 'cryptoindex' },
  { externalCode: 'angelwar', name: '天使快跑', category: 'cryptoindex' },
  { externalCode: 'pachinko', name: '疯狂小钢珠', category: 'cryptoindex' },
];

export function cgCode(externalCode: string): string {
  return providerGameCode(CRYPTOGAME_PROVIDER, externalCode);
}

// EliteHubz 聚合商(2026-08-17,PRD 2026-08-17-elitehubz-integration.md)。
// 目录**真拉接口**(src/integrations/elitehubz/catalog.ts 的 syncEliteHubzCatalog),
// 无种子表 —— 这家一上来就是 2000+ 款,硬编码数组的形态不适用。
// 前缀 `eh` 同时是幂等锚命名空间(providerCapabilities),**登记后绝不许改**。
export const ELITEHUBZ_PROVIDER = 'elitehubz';

export function ehCode(externalCode: string): string {
  return providerGameCode(ELITEHUBZ_PROVIDER, externalCode);
}

/** 幂等同步 cryptogame 目录(平台授权 → 租户上架链从这里取货)。登记在 `integrations/providerRegistry.ts`。 */
export async function syncCryptoGameCatalog(): Promise<number> {
  let n = 0;
  for (const g of DEFAULT_CRYPTOGAME_GAMES) {
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: CRYPTOGAME_PROVIDER, externalCode: g.externalCode } },
      // **不覆盖 name** —— 见上方注释:名称由 game/list 同步,种子表只管建行。
      // 覆盖的话,每次跑这个函数都会把对方同步过来的新名字刷回代码里的旧名。
      update: { category: g.category },
      create: {
        provider: CRYPTOGAME_PROVIDER,
        code: providerGameCode(CRYPTOGAME_PROVIDER, g.externalCode),
        externalCode: g.externalCode,
        name: g.name,
        category: g.category,
      },
    });
    n++;
  }
  return n;
}

export interface CatalogEntry {
  code: string;
  externalCode: string;
  name: string;
  category: string;
  provider: string;
  /** 聚合商下的真实厂商(展示维度:厂商厅/角标)。直连供应商为 null。 */
  vendorCode: string | null;
  vendorName: string | null;
  /** 我方总闸(平台运营的决定)。 */
  enabled: boolean;
  /** 对方现实(目录同步写)。 */
  upstreamEnabled: boolean;
  disabledReason: string | null;
  disabledAt: Date | null;
  disabledBy: string | null;
  missingSince: Date | null;
  delistedAt: Date | null;
  delistedBy: string | null;
}

/**
 * 三方游戏目录。
 *
 * ⚠️ **`includeHidden` 只许后台读侧传**(2026-08-28)。默认(不传)是**玩家可见口径**:
 * 我方开且对方开。后台游戏库必须传 true —— 不传的话被停用/被对方下架的游戏
 * **会从后台列表里一起消失**,运营再也点不回来(这正是加状态位时第一个撞到的坑)。
 *
 * 一个函数两个口径而不是两个函数:映射逻辑只写一份,各写一份必漂,
 * 而漂掉的形态是「后台看到的字段和玩家侧算的不是一回事」。
 * 谁能传这个开关由 `test/gameState.test.ts` 钉住。
 */
export async function listProviderGames(opts?: { includeHidden?: boolean }): Promise<CatalogEntry[]> {
  // **自建模式下整条关掉**(2026-08-07):平台的合约与凭据带不到租户自建的实例上。
  // 收在目录这一处 —— 大厅、分类厅、厂商厅、上架面板、启动链路全都从这里取货,
  // 一处返空,四处自动跟着空。逐处去判的话,漏掉一处的形态就是「点得进去、下注才断」。
  if (!providerGamesAvailable()) return [];
  const rows = await prisma.providerGame.findMany({
    // 玩家可见 = 我方开(enabled,运营决定)**且**对方开(upstreamEnabled,轮询同步的对方现实)。
    // 少判后者的话,对方下架的游戏仍挂在大厅,玩家点进去才失败 —— 正是 r12-A2 要解决的体验问题。
    // ── 玩家可见的口径 2026-08-28 改过一次(用户拍板)──────────────────────
    // 旧口径是「我方开 且 对方开」——维护中的游戏**整卡从大厅消失**。
    // 新口径:维护中 / 疑似退市**留在目录里**(玩家端渲染成遮罩卡、点不进去),
    // 只把「已退市」与「平台停用」摘掉。理由:前两者大概率会回来,整卡消失会让玩家
    // 以为「这个站的游戏在变少」;而遮罩明确说了原因,比凭空消失体面。
    //
    // ⚠️ **可见 ≠ 可玩**。这里放行之后,「点不进去」由 `isGameAvailable` 那道闸负责;
    // 两者少任何一半,都会变成「看得见、也真能开局」——那正是这次改口径最大的风险。
    // ── 2026-08-29 再改一次(用户拍板):「停用·上游维护」也留在目录里 ─────────
    // 手工标维护此前做不到:停用一律整卡消失。现在按原因分流 —— 原因是
    // MASKED_DISABLE_REASON(上游维护)的停用行放行,玩家端渲染成遮罩卡;
    // 其余原因(合规/商务/其他)照旧摘掉。**这里的 SQL 与 `visibleToPlayer` 是同一条
    // 口径的两个形态**,常量共用、守卫钉死 —— 各写一份字面量的话遮罩卡时有时无。
    // (启用时会把 disabledReason 清空,所以不存在 enabled=true 还带着原因的行。)
    // ── 供应商级开关**不在这条 SQL 里**(2026-09-04,task-04)────────────────────
    // 这一支(includeHidden 为假)不只玩家在用:`listTenantGames`(租户后台游戏库)、`catalogCodes`
    //(上架行回填)、平台侧厂商/二级接口都走它。整家关闭的过滤与「上游维护 → 遮罩」的合成落在
    // 玩家真正的出口 `publishedGameMeta` / `isGameAvailable`(见 games.ts 那段说明)——
    // 放进这里会让租户后台整家消失,而 PRD §3.5 要的是后台仍看得见并标「供应商未启用」。
    where: opts?.includeHidden ? {} : {
      delistedAt: null,
      OR: [{ enabled: true }, { disabledReason: MASKED_DISABLE_REASON }],
    },
    orderBy: { name: 'asc' },
  });
  return rows.map((r) => ({
    code: r.code,
    externalCode: r.externalCode,
    name: r.name,
    category: r.category,
    provider: r.provider,
    vendorCode: r.vendorCode,
    vendorName: r.vendorName,
    // 状态位**恒定带出**(不随 includeHidden 变):玩家口径下它们必然都是正常态,
    // 带着不花钱;而随开关变的话,消费方要写两套判断,漏一处就是静默错。
    enabled: r.enabled,
    upstreamEnabled: r.upstreamEnabled,
    disabledReason: r.disabledReason,
    disabledAt: r.disabledAt,
    disabledBy: r.disabledBy,
    missingSince: r.missingSince,
    delistedAt: r.delistedAt,
    delistedBy: r.delistedBy,
  }));
}

export async function getProviderGame(code: string) {
  return prisma.providerGame.findUnique({ where: { code } });
}

// Mint a launch token for a player opening a provider game. The provider quotes
// it back on every wallet call so we can resolve player + tenant + game.
export async function mintLaunchToken(args: {
  provider: string;
  tenantId: string;
  userId: string;
  gameCode: string;
  currency: string;
  /** token 字节数,hex 后长度 ×2。默认 24(48 位);EliteHubz 的 AuthToken 上限 20 位字母数字 → 传 10。 */
  tokenBytes?: number;
  /**
   * 票期封顶:这枚票**无论如何**不许活过这个时刻(2026-09-06,T10)。
   *
   * EliteHubz 的 `/refreshtoken` 传玩家那条浏览器会话的到期时刻 —— 玩家登出 / 会话到期之后,
   * 游戏里那枚票还活着的话,对方仍能拿它认身份、继续扣钱,「退出登录」在三方厅里就成了空话。
   * 留空 = 不封顶(启动时铸票走这条:那一刻玩家刚从我方页面点进去,会话必然新鲜)。
   * 算法单源 `providerTokenSpec.launchTokenExpiresAt`,这里不再判一次。
   */
  notAfter?: Date | null;
  /**
   * 铸票这一刻玩家的来源 IP 与端类型(可选)。
   *
   * **只有这一刻我方知道** —— 之后对方的钱包回调来自对方服务器,那时取 IP 取到的是对方的。
   * 注单页的「下注 IP / 设备」就是从这里流出去的(PRD `2026-09-13-rounds-richer-fields.md` §3.2)。
   * 不传 = 那两列留空,回调侧会按「查不到」处理,不报错。
   */
  launchIp?: string | null;
  launchDevice?: string | null;
}): Promise<string> {
  const token = crypto.randomBytes(args.tokenBytes ?? 24).toString('hex');
  await prisma.providerGameToken.create({
    data: {
      token,
      provider: args.provider,
      tenantId: args.tenantId,
      userId: args.userId,
      gameCode: args.gameCode,
      currency: args.currency,
      launchIp: args.launchIp ?? null,
      launchDevice: args.launchDevice ?? null,
      expiresAt: launchTokenExpiresAt(Date.now(), args.notAfter),
    },
  });
  return token;
}
