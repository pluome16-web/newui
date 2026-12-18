/**
 * **各游戏供应商的能力登记(纯模块:无 IO、无 `server-only`、零 import)。**
 *
 * 存在的理由:这两件事原来在返佣订阅者里写成 `provider === 'cryptogame' ? … : …`,
 * 于是**下一家会静默落进默认那一档** —— 而两档的后果都不小:
 *
 * - `codePrefix` 是**幂等锚的命名空间**。下一家若用了 `pp` 前缀,
 *   它的锚会和历史存量事件的锚撞进同一个域 —— 表现为重投双发,或该发的被误判成已发。
 * - `multiWinPerRound` 决定返佣计提要不要重查整局。写死成「只有 cryptogame 才重查」时,
 *   第三家若也是 1 注 N 派彩,就会按**首个派彩快照**计提 → 净亏被高估 →
 *   给推广人超额发钱,且**零报错**。
 *
 * 加第四家时改这一张表 + `src/integrations/providerRegistry.ts`(启动适配器 / 目录同步函数),
 * 不改判定代码。守卫钉住「每个在库 provider 都必须登记」以及两张表键集相等。
 *
 * ── 为什么键写字面量、不 import `providerGames.ts` 的 `*_PROVIDER` 常量(2026-09-04,task-13)──
 * `providerGames.ts` 现在**反过来读这张表**取前缀(`providerGameCode`),它顶部又是 `server-only` + prisma。
 * 若这里再 import 它,就是一个环 —— 本仓库是 CJS,环里先被加载的一侧会读到 `undefined`,
 * 这张表的键就静默变成 `"undefined"`,typecheck 不报。所以键以字面量写,
 * 与 `providerIntegrationSpec.ts` 同一先例;`test/providerCapabilities.test.ts` 的动态枚举守卫
 * (从 `providerGames.ts` grep 出每个 `*_PROVIDER` 常量再逐个查表)保证字面量不会漂。
 */
export interface ProviderCapability {
  /** 平台游戏码前缀,同时是返佣等幂等锚的命名空间。**登记后绝不许改** —— 换前缀 = 换幂等域。 */
  codePrefix: string;
  /**
   * 一局是否会有**多笔派彩**(1 注 N 派彩)。
   * true → 返佣计提时重查我方账本取整局合计;false → 用事件里的快照。
   */
  multiWinPerRound: boolean;
  /**
   * 事件里的 `roundRef` 是不是「游戏码 + 局号」的复合键。
   *
   * cryptogame 的局号只是**场次号,跨游戏会撞号**,所以事件里带的是 `{ext}:{roundId}`,
   * 而落库的 `ProviderTransaction.roundRef` 存的是裸局号。PP 两者相同。
   *
   * 这条原来只活在订阅者的一行注释里(`'{ext}:{roundId}' → '{roundId}'`),
   * 于是「怎么从事件还原出查询键」和「怎么从落库行拼出幂等锚」是两处各写一遍的知识 ——
   * 2026-08-07 盘点指出:第三家若形态不同,切出来的键是垃圾,查不到任何行、
   * 净亏算成 0、**该供应商全部返佣静默归零**(不多发钱,连账都对得上,所以最难发现)。
   */
  compositeRoundRef: boolean;
  /**
   * 目录同步函数的**名字**(可序列化的元数据;函数本体在 `providerRegistry.ts`,那边带 `server-only`)。
   * null = 这家没有目录同步。守卫钉住:registry 里登记的函数 `.name` 必须与这里逐字相等 ——
   * 名字对不上 = 登记的和接线的不是同一个函数。
   */
  catalogSync: string | null;
  /**
   * 这家的**厂牌**有各自的结算币种清单,上架要过币种闸(2026-09-05,T15)。
   *
   * true = 目录同步会顺带拉一次对方的厂牌清单落进 `ProviderVendor`,而上架接口与上架页
   * 按 `providerVendorSpec.vendorCurrencyState` 判这一款能不能上。
   * false = 这家没有厂牌这一层(直连供应商),或者对方不按厂牌分币种 —— 上架不受这道闸管。
   *
   * ⚠️ **它决定的是「受不受管」,不是「支不支持」**:登记为 true 而清单一次都没拉到时,
   * 判定走 `unknown` 那一档(**放行 + 页面写明未同步**),不是整家灰掉 —— 理由见
   * `providerVendorSpec.ts` 的文件头。写成 false 的那一天,这家的游戏会静默地
   * **完全不受币种闸管**,而 typecheck 与单测都看不出来,所以别为了省事关掉它。
   */
  vendorCurrencyGate: boolean;
  /**
   * 这家**怎么告诉我方「这一局结了」**。它决定「没有下文」该被读成什么(2026-09-08,D-105)。
   *
   * - `'explicit'` —— 对方有独立的「局已完结」动词,**不发钱也落行**(EliteHubz 的
   *   `/complete` → `COMPLETE` 锚)。所以「没有下文」= 对方真的还没给下文,可以判**待结算**。
   * - `'payoutOnly'` —— 结算信号**只走派彩路径**,输局天然不产生任何行(cryptogame:
   *   `round.settled` 只在派彩函数体内发,取证 `providerRoundGapSpec.ts` 的
   *   `PROVIDER_GAP_NOTE.cryptogame`「全输局天然没有终结事件」)。所以「没有下文」
   *   **不能**读成待结算 —— 那是这家最常见的正常结局(输)。要判还在等,只能靠
   *   对方下发的**预定结算时刻** `ProviderTransaction.roundSettleTime`。
   *
   * ⚠️ 写错的形态是 **bug 翻面而不是报错**:把 `payoutOnly` 写成 `explicit`,
   * 这家**每一笔输局**都会显示「待结算」并在阈值后标黄 —— 一页里只要有一行永远黄着,
   * 整页就没人看了(与 `providerRoundGapSpec` 的 `GAP_IS_TODO` 同一条判据)。
   * 反过来写,真悬着的局会静默地不出现。**接第三家时必须去问对方「输局发不发结算消息」**,
   * 不许照抄邻居那一行。
   */
  settlementSignal: 'explicit' | 'payoutOnly';
}

export const PROVIDER_CAPS: Record<string, ProviderCapability> = {
  // cryptogame 是直连供应商:它自己就是那一家,没有「厂牌」这一层 → 不受币种闸管。
  cryptogame: { codePrefix: 'cg', multiWinPerRound: true, compositeRoundRef: true, catalogSync: 'syncCryptoGameCatalog', vendorCurrencyGate: false, settlementSignal: 'payoutOnly' },
  // EliteHubz(2026-08-17):交易号/局号的唯一性范围**对方未答**(清单 7/8/10/11),
  // 两项都取安全侧 —— 重查整局恒准确、复合键恒不撞。答复只会收紧,超集实现不用重写;
  // 且 codePrefix 是幂等锚命名空间,**落库后即使对方答「全局唯一」也不回改**(改 = 换幂等域)。
  // EliteHubz 是聚合商:一家网关下 13 个厂牌,**币种逐厂牌不同**(staging 实测含 USD 的只有 JILI)→ 受币种闸管。
  elitehubz: { codePrefix: 'eh', multiWinPerRound: true, compositeRoundRef: true, catalogSync: 'syncEliteHubzCatalog', vendorCurrencyGate: true, settlementSignal: 'explicit' },
};

/**
 * **厂牌级的结算信号覆盖**(2026-09-14,PRD `docs/prd/2026-09-14-settlement-signal-per-vendor.md`)。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────────
 * `PROVIDER_CAPS` 一家一条,而**聚合商一家网关下十几个厂牌、每家用各自的游戏引擎**,
 * 「输局发不发完结消息」逐家不同。一条登记盖住整家,必然有一批是错的:
 * 2026-09-14 实测 EliteHubz —— Pragmatic Play 333 局里 249 局收到完结,
 * 而 **JILI 8699 局、JDB 303 局一条都没有**。按整家登记成 `explicit` 的后果是
 * 那两家**每一笔输局**都显示「待结算」:全站 333 局待结算里 331 局是假信号,
 * 而真正悬着的 2 局淹在里面没人看得见。
 *
 * ── 只覆盖**有依据**的厂牌,其余回落供应商那一档 ────────────────────────────
 * 默认档保持 `explicit`(= 回落 `PROVIDER_CAPS`),**方向是有意选的**:
 * 写错成 `explicit` 的表现是「吵但看得见」,写错成 `payoutOnly` 是
 * **真悬着的局静默消失**。吵可以靠逐家实测收敛,瞎不会自己好。
 *
 * ⚠️ **每条都必须写 `evidence`,守卫断言它非空。** 随手可加的条目等于没有登记
 * (与 `crossTenantSweeps` / `rawSqlTenantScopes` 同一个模式)。
 * 只有**观测到过**才登记:Hacksaw 161 局全是「下注+派彩」、一局只-BET 的都没有,
 * 所以「它发不发完结」**实际上没被观测到** —— 不登记,让它走默认档。
 * Spribe 只有 2 局样本,同理不登记。
 */
export interface VendorSettlementEntry {
  signal: ProviderCapability['settlementSignal'];
  /** 凭什么这么登记。实测多少局 / 对方哪封回信 —— 空字符串过不了守卫。 */
  evidence: string;
}

export const VENDOR_SETTLEMENT_SIGNAL: Readonly<Record<string, Readonly<Record<string, VendorSettlementEntry>>>> = {
  elitehubz: {
    JILI: { signal: 'payoutOnly', evidence: '2026-09-14 实测:8699 局收到完结回调 0 局(输局只发 deduct)' },
    JDB: { signal: 'payoutOnly', evidence: '2026-09-14 实测:303 局收到完结回调 0 局;其中 237 局只有 deduct' },
    PRGM: { signal: 'explicit', evidence: '2026-09-14 实测:333 局中 249 局收到完结回调,只-BET 仅 1 局(99.7% 有结论)' },
  },
};

/**
 * 某个**厂牌**怎么告诉我方「这一局结了」。查不到厂牌覆盖就回落供应商那一档。
 *
 * `vendorCode` 传 null / 未登记 → 回落,**不是**报错:厂牌码由游戏码前缀算出来,
 * 而那是个可能取不到的值(老行、别家供应商),取不到时按整家的档位判是安全的那一侧。
 */
export function settlementSignalOf(
  provider: string | null | undefined,
  vendorCode?: string | null,
): ProviderCapability['settlementSignal'] {
  const byVendor = provider ? VENDOR_SETTLEMENT_SIGNAL[provider] : undefined;
  const hit = byVendor && vendorCode ? byVendor[vendorCode] : undefined;
  return hit ? hit.signal : capsOf(provider).settlementSignal;
}

/**
 * SQL 侧要的「这个供应商下,哪几个厂牌不发完结消息」。
 * 与 `payoutOnlyProviders()` 同一个形状:名单从登记表派生,**SQL 里不写第二份**。
 */
export function payoutOnlyVendors(provider: string): string[] {
  const byVendor = VENDOR_SETTLEMENT_SIGNAL[provider];
  if (!byVendor) return [];
  return Object.entries(byVendor).filter(([, v]) => v.signal === 'payoutOnly').map(([k]) => k).sort();
}

/**
 * **存量事件不带 provider 时回的那一档**(见 `capsOf`)。
 *
 * 它长得像一条供应商登记,但**不在 `PROVIDER_CAPS` 里** —— 因为它对应的那家
 * (我方直连的 PP 电子模拟器)已于 2026-09-04 整家退役,不该再出现在任何
 * 「现在接了哪几家」的枚举里(启动、拨测、出站分类、接入字段都按那张表动态枚举)。
 *
 * 那为什么还留着:**已落库的 `pp:{txRef}` 幂等锚一个都不能变**。历史流水与账本分录
 * 按红线保留,而队列里若还躺着不带 `provider` 字段的存量事件,它重放时必须拼出
 * 与当年逐字相同的锚;换一个前缀 = 换幂等域 = 同一笔返佣可能被再发一次。
 * `codePrefix` 登记后绝不许改这条规矩,对已退役的那一档同样成立。
 */
const LEGACY_CAP: ProviderCapability = {
  codePrefix: 'pp', multiWinPerRound: false, compositeRoundRef: false, catalogSync: null, vendorCurrencyGate: false,
  // 整家已退役,不会再有新流水;给 `explicit` = 维持这一档存量行今天的判定,不改历史。
  settlementSignal: 'explicit',
};

/**
 * 取某个供应商的能力。**未登记的供应商走安全侧**,而不是套用 PP 的那一档:
 * - 前缀用**供应商名本身** —— 保证与 `pp` / `cg` 不同域,不会撞已有的锚;
 * - 重查整局 = true —— 从我方账本重算总是准确的,快照才是近似值。
 *
 * `provider` 缺省(存量事件不带这个字段)时回 `LEGACY_CAP`(见那条注释):
 * **已落库的 `pp:{txRef}` 锚一个都不能变。**
 */
export function capsOf(provider: string | undefined | null): ProviderCapability {
  if (!provider) return LEGACY_CAP;
  // `settlementSignal` 未登记时取 `'explicit'` —— 那是**今天全仓的行为**(没有下文就算悬着),
  // 所以接第三家而忘了登记时,行为不会静默改变,只是它的输局会显示成待结算(看得见,有人会问)。
  // 反过来默认 `'payoutOnly'` 的话,真悬着的局会**静默不出现** —— 看不见的那一侧更贵。
  return PROVIDER_CAPS[provider] ?? { codePrefix: provider, multiWinPerRound: true, compositeRoundRef: false, catalogSync: null, vendorCurrencyGate: false, settlementSignal: 'explicit' };
}

/**
 * `settlementSignal === 'payoutOnly'` 的那几家(**从登记表派生,不手写**)。
 *
 * 给 SQL 侧用:三方注单页走裸 SQL 聚合,算不动 `awaitingSettlement` 那个 JS 谓词,
 * 只能把「哪几家是沉默输局」这份名单拼进 SQL。**手抄一份的形态是**:
 * 登记表改了而 SQL 没改,页面照常显示、没有任何报错,只是那一家的输局又开始显示「待结算」。
 *
 * ⚠️ SQL 侧要写成 `provider NOT IN (本名单)` 而不是 `IN (explicit 名单)` ——
 * 这样**未登记的第三家**自动落进 `explicit`,与 `capsOf` 的回落档一致。
 * 写成 `IN` 的话两侧对未登记供应商的判定会相反,而那正是最不容易被发现的一种漂。
 */
export function payoutOnlyProviders(): string[] {
  return Object.entries(PROVIDER_CAPS)
    .filter(([, c]) => c.settlementSignal === 'payoutOnly')
    .map(([name]) => name)
    .sort();
}

/**
 * **平台游戏码的唯一构造点**(`cryptogame` + `sanguo` → `cg:sanguo`)。
 *
 * 2026-09-04 之前 `providerGames.ts` 里几个 `xxCode` 各写了一遍 `` `cg:${…}` `` ——
 * 与这张表的 `codePrefix` 是**第二份**同样的知识,两份漂开的形态是:目录里落的码用一个前缀、
 * 返佣锚用另一个,`gameExtOf` 切出来的 ext 是垃圾,该供应商返佣静默归零。现在只剩这一处。
 */
export function providerGameCode(provider: string, externalCode: string): string {
  return `${capsOf(provider).codePrefix}:${externalCode}`;
}

/**
 * **事件里的 `roundRef` 怎么拼**(发事件的一侧用)。
 * `gameExt` = 平台游戏码去掉前缀的那一段;`rawRoundRef` = 落库用的裸局号。
 */
export function eventRoundRef(provider: string | null | undefined, gameExt: string, rawRoundRef: string): string {
  return capsOf(provider).compositeRoundRef ? `${gameExt}:${rawRoundRef}` : rawRoundRef;
}

/** 平台游戏码去掉供应商前缀的那一段(`cg:sanguo` → `sanguo`)。别在调用点写死前缀长度。 */
export function gameExtOf(provider: string | null | undefined, gameCode: string): string {
  return gameCode.slice(capsOf(provider).codePrefix.length + 1);
}

/** 反向:从事件的 `roundRef` 还原出**落库用的裸局号**(消费与冲正两侧用)。 */
export function rawRoundRef(provider: string | null | undefined, eventRef: string, gameCode: string): string {
  const caps = capsOf(provider);
  if (!caps.compositeRoundRef) return eventRef;
  const ext = gameExtOf(provider, gameCode);
  return eventRef.slice(ext.length + 1);
}

/**
 * **返佣幂等锚的唯一构造点。**
 *
 * 计提侧(订阅者)与冲正侧(退款/回滚)必须拼出**同一个字符串**,否则冲正找不到计提行 ——
 * 而那种失败是完全静默的:退款成功、佣金留着,两边各自看都正常。
 */
export function providerRoundAnchor(provider: string | null | undefined, eventRef: string): string {
  return `${capsOf(provider).codePrefix}:${eventRef}`;
}

/**
 * **后台「游戏注单」把三方流水拼成一局时用的分组键**(读侧;2026-09-05,T04 / 盘点 #6)。
 *
 * 此前读侧只按 `roundRef` 分组 —— 而这张表上面 `compositeRoundRef` 那条注释早就写着:
 * cryptogame 的局号只是场次号,**跨游戏会撞号**;EliteHubz 的唯一性范围对方未答,同样按会撞处理。
 * 写侧(事件、返佣锚)早已用复合键,读侧没跟上,后果是两个玩家 / 两款游戏同号的局
 * 在记录页被并成一行、归到先出现的玩家名下,金额也叠在一起。
 *
 * 键 = provider + userId + (gameCode ?? '') + (roundRef ?? txRef)。**放在这张表旁边**是有意的:
 * 「局号在什么范围内唯一」这条知识只许有一处,写侧读侧都从这里拿。
 * 分隔符 `|`:前三段(供应商名 / cuid / 平台游戏码)都不含它,局号在最后一段,
 * 所以对方局号里就算带 `|` 也移不动前面的边界。
 */
export interface ProviderRoundKeyInput {
  provider: string;
  userId: string;
  gameCode: string | null;
  roundRef: string | null;
  txRef: string;
}

export function providerRoundKey(t: ProviderRoundKeyInput): string {
  return `${t.provider}|${t.userId}|${t.gameCode ?? ''}|${t.roundRef ?? t.txRef}`;
}

/**
 * **PP(直连 Pragmatic Play 电子模拟器)整家退役的时刻**(2026-09-15,T06)。
 *
 * 依据:`LEGACY_CAP` 那条注释原文「那家(我方直连的 PP 电子模拟器)已于 2026-09-04 整家退役」
 * (本文件上方,同一份历史)。取证时 `docs/decisions.md` 没有单独的 ADR/D 编号记这个日期 ——
 * 现存的唯一书面依据就是这条注释,所以这里直接引它,不另造一个不存在的出处。
 *
 * 用途(T06 §3.2):判断一条**晚于**这个时刻却仍缺 `provider` 字段的 `round.settled` 事件
 * 是不是畸形 —— 正常路径产生不出这类事件(发射侧已把 `provider` 收紧成必填),
 * 它只会来自改动上线前已入队的补漏事件。**早于**这个时刻缺 `provider` 才是正常的历史存量
 * (当年的 PP 事件本来就不带这个字段),按 `LEGACY_CAP` 回落处理。
 */
export const PP_RETIRED_AT = new Date('2026-09-04T00:00:00Z');
