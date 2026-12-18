import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * **接一家游戏供应商时,「文件级落点」的登记表**(task-14,2026-09-04)。
 *
 * ## 为什么需要它
 *
 * 接入面已经有七张**数据登记表**(`PROVIDER_CAPS` / `PROVIDER_ADAPTERS` / `PROVIDER_FIELDS` /
 * `OUTBOUND_CLASS` / `PROBE_SCOPE_OF` / `PROVIDER_PROBES` / `UNSUPPORTED_SINKS`),
 * 每张都有「每个 `*_PROVIDER` 常量都必须在表里」的动态枚举守卫 —— 漏登记会红。
 *
 * 但还有一类落点**不住在任何表里,只住在文件系统里**:无缝钱包实现、回调路由、
 * 跟随对方目录的同步、种子目录表、冲返佣的退款路径、回归脚本。守卫要检查它们,
 * 就只能写死一份文件清单 —— 于是变成「按厂商各写一份」,而**第四家漏加时全绿**
 * (盘点 #15 实证:`test/betLimits.test.ts` 标题写「三个下注入口」却只扫两家,
 * EliteHubz 靠另一条兜着)。
 *
 * 这张表就是那份清单的**唯一事实源**:守卫不再各写各的文件名,一律从这里循环。
 *
 * ## 为什么在 test/ 而不是 src/
 *
 * 它记的全是**给守卫用的**元信息(锚点函数名、种子常量名、回归脚本路径),
 * 产品代码一行都不读。放进 `src/` 只会给运行时增加一份没人消费的死配置
 * (本项目管这个叫「假配置面」)。task-14 的硬约束也是不改 `src/**`。
 *
 * ## 「没有这一处」怎么写
 *
 * 不是每家都有每一处(EliteHubz 没有退款动词、也没有种子表)。
 * 那种情况写 `{ none: '为什么没有' }`,**理由必须是一句话,不许写「同上」「无」** ——
 * 与 `src/lib/crossTenantSweeps.ts` 的豁免登记同一条规矩:
 * **随手可加的白名单等于没有守卫**,所以出口是登记表 + 理由,而不是注释豁免。
 *
 * ⚠️ `none` 是一个**声明**,不是一个跳过:它会出现在《接一家新供应商要动哪几处》
 * 的验收里,读的人看得到你说了「这家没有」以及为什么。
 */

/** 一处落点:要么给路径/名字,要么写明为什么这家没有。 */
export type Landed = string | { none: string };

/** 种子目录表:运行时那份常量 + `prisma/seed.ts` 里那份的起始锚。 */
export type SeedLanded = { runtime: string; seed: string } | { none: string };

export interface ProviderLanding {
  /** 这家在**运营看得懂的文案**里怎么点名(`BET_TRIGGER_SCOPE_NOTE` 这类句子按它逐家断言)。 */
  copyName: string;
  /** 无缝钱包实现文件。 */
  wallet: Landed;
  /** 钱包里「下注 / 扣款」那个导出函数名 —— 单笔上限与幂等短路的先后顺序在它体内判。 */
  betFn: Landed;
  /**
   * **其余的下注入口**(2026-09-15 战役「三方游戏修复」T07 · 契约对照 K-02)。
   *
   * 一家可以不止一个下注入口:EliteHubz 的 BetNSettle 一次回调同时下注与派彩,它和 `ehDeduct`
   * 一样是新局的入口,冻结 / 资金保护态 / 单笔上限 / 上架与停用 / 防重复之前只许白名单,**一条都不能少**。
   * 只登记 `betFn` 一个的话,守卫对第二个入口静默不查 —— 「敞口护栏必须覆盖每一条下注路径」就只剩一半。
   *
   * 为什么不把 `betFn` 改成数组:`test/providerOnboarding.test.ts` 按 `betFn` 这个字段认回归脚本,
   * 那份清单与 `docs/integrations.md` 表格逐字同步,改名会连带两处(本单不碰)。
   * 所有「每个下注入口」的守卫一律经 `betFnsOf` 取,**不许再直接读 `betFn`**。
   *
   * 漏登记会红:`test/betLimits.test.ts` 按「函数体里发了下注事件」反向找出钱包里全部下注入口,
   * 不在登记里的点名报出来(判据与登记无关,纪律「守卫与被验对象同源 = 断言恒真」)。
   */
  otherBetFns: string[];
  /**
   * 「这款现在还能不能开**新局**」那道可玩性闸的函数名(task-16 / 盘点 #3)。
   *
   * 守卫按它判两件事:**下注侧必须调、且排在幂等短路之后** · **派彩/冲正侧一次都不许调**。
   * 登记的是函数名而不是文件里某段字符串 —— 改名时守卫红在「这个名字在钱包里找不到」上,
   * 而不是安静地扫一个不存在的词然后全绿(纪律 ②ˣ)。
   */
  openGateFn: Landed;
  /**
   * **钱进玩家口袋**的那些导出函数名:派彩 / 结算完成 / 冲正 / 退款。
   *
   * 这些函数体内**一次都不许**出现可玩性闸 —— 钱是玩家赢的(或本来就是他的),
   * 与「这款还上不上架」无关,与「派彩不查冻结」同一条判据。
   */
  payoutFns: string[];
  /** 钱包回调的 API 路由文件。 */
  walletRoute: Landed;
  /** 「这一注不算数了」的路径(退款 / 回滚 / 孤儿自愈),每条都必须冲返佣。 */
  refund: string[] | { none: string };
  /** 跟随对方目录的同步文件 —— 要打/清 `missingSince` 时间锚,否则那批游戏的状态机是断的。 */
  upstreamSync: Landed;
  /** 种子目录表(运行时常量 ↔ `prisma/seed.ts`)。 */
  seedTable: SeedLanded;
  /** 至少一个真的跑这家接入面的回归脚本。 */
  e2e: Landed;
}

export const PROVIDER_LANDINGS: Record<string, ProviderLanding> = {
  cryptogame: {
    copyName: 'cryptogame',
    wallet: 'src/integrations/cryptogame/wallet.ts',
    betFn: 'cgBet',
    otherBetFns: [],
    openGateFn: 'assertGameOpen',
    payoutFns: ['cgWin', 'cgRollback'],
    walletRoute: 'src/app/api/integrations/cryptogame/wallet/[action]/route.ts',
    // `pendingRounds.ts` 是**三家通用**的那一条(T09 的人工作废):它按 provider 参数走,
    // 所以每一家的 refund 清单里都要有它 —— 只登记在其中一家的话,另一家的作废路径
    // 就没有任何守卫在数,而漏冲副作用的形态完全静默。
    refund: ['src/integrations/cryptogame/wallet.ts', 'src/lib/cryptogameRecon.ts', 'src/lib/pendingRounds.ts'],
    upstreamSync: 'src/lib/cryptogameHealth.ts',
    seedTable: { runtime: 'DEFAULT_CRYPTOGAME_GAMES', seed: 'const CG_GAMES = [' },
    e2e: 'scripts/e2e-cryptogame.ts',
  },
  elitehubz: {
    copyName: 'EliteHubz',
    wallet: 'src/integrations/elitehubz/wallet.ts',
    betFn: 'ehDeduct',
    // BetNSettle(Type 19):一次回调下注 + 派彩,是第二个开新局的入口(T07 · D-265 ③)。
    // **不进 `payoutFns`**:那张表的守卫要求「一次都不许查可玩性」,而 BetNSettle 开的是新局,必须查。
    // 它往玩家口袋打钱的那一半由入账登记表(`test/providerCreditSteps.ts`)表态挂作废检查。
    otherBetFns: ['ehBetNSettle'],
    openGateFn: 'assertGameOpen',
    // 钱进玩家口袋(或本来就是他的)的路径:派彩 · 结算完成 · 退款族三个动词。
    // **2026-09-06(T06)勘误**:原写「对方没有回滚/退款动词」—— 那句话当时就是错的
    // (对方文档 §2.7 `/refund` 五子类型 · §2.6 Win Type 3 Resettle · §2.12 `/reopenround`),
    // 只是我方没实现,于是被记成了「对方没有」。现已实现,三个动词各自带幂等短路。
    payoutFns: ['ehWin', 'ehComplete', 'ehRefund', 'ehResettle', 'ehReopenRound'],
    walletRoute: 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts',
    // 「这一注不算数了」的路径:`/refund`(取消整局 / 取消指定交易 / 收回派彩 / 调整)
    // 与 Win Type 3 Resettle 都在这个文件里,两者都必须走共用冲正件。
    // 2026-10-11:真人局「派彩正好等于下注」认定为和局退本(PRD 2026-10-11-live-push-void)也是「这一局不算数了」,
    // 同样只经共用冲正件(`pushVoid.ts`,挂在整局结算出口上)。
    refund: ['src/integrations/elitehubz/wallet.ts', 'src/lib/pendingRounds.ts', 'src/lib/pushVoid.ts'],
    upstreamSync: 'src/integrations/elitehubz/catalog.ts',
    seedTable: { none: '目录全量来自对方 /api/sm/services/games 真拉,我方不留种子表' },
    e2e: 'scripts/e2e-elitehubz.ts',
  },
};

// ── 枚举源 ────────────────────────────────────────────────────────────────────

const GAMES_FILE = 'src/lib/providerGames.ts';

export interface ProviderConst {
  /** 常量名,如 `CRYPTOGAME_PROVIDER` —— 源码里的 upsert 锚点写的是它,不是值。 */
  name: string;
  /** 常量值,如 `cryptogame` —— 各张登记表的键写的是它。 */
  value: string;
}

/**
 * `providerGames.ts` 里每个 `*_PROVIDER` 常量。**接入面所有动态枚举守卫的唯一扫描面。**
 *
 * 前置断言防「扫描面塌了空转」:常量改名 / 文件搬走时,守卫要红在「扫不到」上,
 * 而不是安静地遍历一个空数组然后全绿(纪律 ②ᶻ″)。
 */
export function providerConsts(): ProviderConst[] {
  const src = readFileSync(GAMES_FILE, 'utf8');
  const consts = [...src.matchAll(/export const (\w*_PROVIDER) = '([^']+)'/g)]
    .map((m) => ({ name: m[1], value: m[2] }));
  // 下限 2:2026-09-04 我方直连的 PP 电子整家退役,在册从三家变两家。**这是产品决定,不是扫描面塌了** ——
  // 下限的作用是「正则失配 / 文件搬走时要红在扫不到上」,所以它跟着在册家数走,不是一个永远不动的数。
  assert.ok(consts.length >= 2,
    `前置断言:${GAMES_FILE} 里只扫到 ${consts.length} 个 *_PROVIDER 常量,扫描面塌了 —— 不是「供应商变少了」`);
  return consts;
}

/** 只要值的那一半(各张登记表的键)。 */
export function providerKeys(): string[] {
  return providerConsts().map((c) => c.value);
}

/** 落点登记:取一家。缺登记直接断言失败并说清该去改哪儿。 */
export function landingOf(provider: string): ProviderLanding {
  const l = PROVIDER_LANDINGS[provider];
  assert.ok(l,
    `供应商 ${provider} 没有落点登记(test/providerLandings.ts 的 PROVIDER_LANDINGS)—— ` +
    '接入面的文件级守卫(钱包 / 路由 / 目录同步 / 种子表 / 冲返佣 / 回归脚本)全都够不着它');
  return l;
}

/**
 * 一家的**全部下注入口**(`betFn` + `otherBetFns`)。每个「逐下注入口」的守卫一律从这里取。
 * 登记了钱包却没登记 `betFn` 直接断言失败 —— 守卫要红在「找不到入口」上,而不是遍历一个空数组全绿。
 */
export function betFnsOf(provider: string, l: ProviderLanding): string[] {
  assert.ok(typeof l.betFn === 'string',
    `${provider} 登记了钱包却没登记下注函数名(betFn)—— 守卫找不到该在哪一段里比先后`);
  const all = [l.betFn as string, ...l.otherBetFns];
  assert.equal(new Set(all).size, all.length, `${provider} 的下注入口登记重复了:${all.join('、')}`);
  return all;
}

/** `{ none: … }` 判定 —— 顺手校验理由不是敷衍(与 crossTenantSweeps 的豁免同一条规矩)。 */
export function noneReason(v: Landed | string[] | SeedLanded, label: string): string | null {
  if (typeof v === 'string' || Array.isArray(v)) return null;
  if (!('none' in v)) return null;
  const why = v.none;
  assert.ok(typeof why === 'string' && why.trim().length >= 10,
    `${label}:写了「这家没有」却没给理由 —— 理由太短(${JSON.stringify(why)})`);
  assert.ok(!/^(同上|无|没有|n\/a|na)$/i.test(why.trim()),
    `${label}:理由写成了「${why}」—— 随手可加的白名单等于没有守卫,要写清为什么这家没有这一处`);
  return why;
}

/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么这么做」会让断言恒真(踩过三次)。 */
export function stripComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');
}
