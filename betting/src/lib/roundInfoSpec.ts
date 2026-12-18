/**
 * 供应商「局内明细」与「有效投注额」的**口径纯层**(无 IO、无 `server-only`、客户端安全)。
 *
 * PRD `docs/prd/2026-09-13-rounds-richer-fields.md`(2026-09-13 定稿)。
 *
 * ── 为什么单独一个文件,而不是并进 `adminRoundSpec` ──────────────────────────
 * 这一层有**两个方向的消费方**:后台读侧(列表 / 抽屉 / 导出)与**钱包写侧**
 * (`integrations/elitehubz/wallet.ts` 落 BET 行之前要先把对方的原始数组解析一遍)。
 * `adminRoundSpec` 是「后台那一页」的口径层,把写侧要用的东西塞进去,
 * 下一个人看到钱包 import 一个叫 `adminRoundSpec` 的模块只会以为接错了。
 *
 * ── 硬约束:本文件所有函数**对任意输入都不许抛** ────────────────────────────
 * 写侧在**事务之外**调 `parseRoundInfo`,但它的返回值要进事务里那条 `create`。
 * 一旦这里抛了,整条下注链路就断在一个纯展示字段上 —— 而下注失败是资损级的体验事故。
 * 对方的这个字段我方**没有真实响应样例**(文档 v1.20.2 附录只给了三个示例 JSON),
 * 形状不符是常态而不是异常:认不出就当没有,返回 `null`。
 * `test/roundInfoSpec.test.ts` 有一条断言喂各种畸形输入,验它不抛。
 */

// ── 对方的形状(全部可选 —— 没有真实样例,一个都不许假设必有)────────────────

/** 对方文档附录「Game Round Info model」里一条的形状。 */
export interface RawRoundInfoLeg {
  Match?: unknown;
  BetType?: unknown;
  Selection?: unknown;
  OddsType?: unknown;
  Odds?: unknown;
  BetPerLine?: unknown;
  Lines?: unknown;
}

/** 归一化之后的一注。**全部是字符串或 null** —— 这一层只管展示,不参与任何计算。 */
export interface RoundInfoLeg {
  /** 体育是「Spain vs Germany」;真人 / 老虎机是图片或视频链接(见 `matchKind`)。 */
  match: string | null;
  /** 玩法(1X2 / Over-Under …)。 */
  betType: string | null;
  /** 选项(Germany / Banker …)。 */
  selection: string | null;
  /** 赔率制式(Decimal / HongKong / Malay …,对方附录 12 种)。 */
  oddsType: string | null;
  odds: string | null;
  betPerLine: string | null;
  lines: string | null;
}

/**
 * `Match` 这一格装的是**两种完全不同的东西**,对方用同一个字段名:
 * 体育是对阵文字,真人 / 老虎机是图片或视频链接(文档示例写着 `[image link or video link]`)。
 * 页面必须分开渲染 —— 把一条 `https://…` 当对阵名直接印出来,运营看到的是一行乱码。
 */
export type MatchKind = 'text' | 'link' | 'none';

export function matchKind(leg: RoundInfoLeg): MatchKind {
  if (!leg.match) return 'none';
  return /^https?:\/\//i.test(leg.match) ? 'link' : 'text';
}

// ── 解析 ────────────────────────────────────────────────────────────────────

/** 取字符串:数字也接(对方示例里 `Odds: 2.10` 是裸数字,而 `Lines: "20"` 是字符串)。 */
function str(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * 对方原始值 → 归一化数组。**认不出就返回 `null`,不返回空数组。**
 * **写侧专用** —— 读库一律走 `readStoredRoundInfo`(库里存的已是本函数的产出,再调一遍恒为 null,T08)。
 *
 * 两者必须分得开:`null` = 对方没给 / 给了看不懂的东西;`[]` 在本层**不会出现**
 * (真的是空数组也归 `null`)。页面据此显示「供应商未提供本局明细」,
 * 而不是一个空着的区块 —— 空区块与「我方没存下来」长得一模一样。
 *
 * 入参刻意是 `unknown`:调用方把对方 body 里那一格原样递进来,不要在外面先断言形状。
 */
export function parseRoundInfo(raw: unknown): RoundInfoLeg[] | null {
  // 对方文档写的是数组;但同一份文档在字段表里把它标成 `object`,
  // 所以单个对象也接住 —— 只按数组写的话,对方发单对象时这一格永远是空。
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: RoundInfoLeg[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as RawRoundInfoLeg;
    const leg: RoundInfoLeg = {
      match: str(r.Match),
      betType: str(r.BetType),
      selection: str(r.Selection),
      oddsType: str(r.OddsType),
      odds: str(r.Odds),
      betPerLine: str(r.BetPerLine),
      lines: str(r.Lines),
    };
    // 七格全空的条目丢掉:对方在不支持的游戏上会发一条全 null 的占位,
    // 留着它页面会显示一行什么都没有的「注」,比不显示更让人以为数据坏了。
    if (Object.values(leg).some((v) => v !== null)) out.push(leg);
  }
  return out.length ? out : null;
}

// ── 读库(2026-09-18,T08 · D-286)──────────────────────────────────────────────

/** 存下来的值只会是字符串(写侧 `str` 的产出)或 null;别的类型一律当没有。 */
function storedStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

/**
 * **读侧专用**:`ProviderTransaction.roundInfo` 列里的值 → 归一化数组。认不出就 `null`。
 *
 * ── 为什么不能对库里的值再调 `parseRoundInfo` ────────────────────────────────
 * 写侧(`integrations/elitehubz/wallet.ts` 四处)收到对方的 `GameRoundInfo` 时**先**调
 * `parseRoundInfo`,把对方的大写字段(`Match / BetType / …`)归一化成小写字段(`match / betType / …`)
 * **再存**。读侧若对存下来的值再调一遍 `parseRoundInfo`,它找的是大写字段 → 一个都找不到 → 判成
 * 「对方没给」:注单列表「玩法」恒为「—」、导出五列恒空、抽屉写着「供应商未提供本局明细 ——
 * 不是我方漏存」(对方给了、我方也存了,这句是反话)。藏了三天,因为夹具直接往库里写对方的
 * 原始大写格式,绕过了写侧那次归一化(2026-09-18 PO 走查准备实测,L-139)。
 *
 * ── 不兼容大写形状(有意)────────────────────────────────────────────────────
 * 写侧从 `57909ca1`(2026-09-13)起只存归一化形状,库里的大写形状只可能来自「夹具直写对方原始格式」。
 * 兼容它就是给那条永远绿的路留门 —— 夹具照旧直写,读侧照旧认得,写侧与读侧对不上的那一天
 * 仍然没有任何东西会红。`test/roundInfoSpec.test.ts` 钉着:喂大写形状 → `null`;
 * 喂**写侧真实产出**(`parseRoundInfo` 的结果过一遍 JSON 往返,与进库出库同形)→ 原样读回。
 *
 * 与 `parseRoundInfo` 同一条硬约束:对任意输入都不许抛。七格全空的条目丢掉,一条不剩返回 `null`。
 */
export function readStoredRoundInfo(stored: unknown): RoundInfoLeg[] | null {
  if (!Array.isArray(stored)) return null;
  const out: RoundInfoLeg[] = [];
  for (const item of stored) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Partial<Record<keyof RoundInfoLeg, unknown>>;
    const leg: RoundInfoLeg = {
      match: storedStr(r.match),
      betType: storedStr(r.betType),
      selection: storedStr(r.selection),
      oddsType: storedStr(r.oddsType),
      odds: storedStr(r.odds),
      betPerLine: storedStr(r.betPerLine),
      lines: storedStr(r.lines),
    };
    if (Object.values(leg).some((v) => v !== null)) out.push(leg);
  }
  return out.length ? out : null;
}

// ── 展示口径 ────────────────────────────────────────────────────────────────

/**
 * 列表那一列的「玩法」**一行文字**。多注时只显示首注 + 还有几注 ——
 * 列表列宽有限(见 `.claude/rules/admin-design.md`「一格里元素的数量不许随数据变」),
 * 铺开会让行高逐行不同。完整清单在抽屉里。
 *
 * 没有玩法信息时返回 `null`,**由调用方渲染成「—」**,不在这里拼那个横杠 ——
 * 占位符长什么样是展示决定,散在口径层里就会有第二种写法。
 */
export function betTypeLine(legs: RoundInfoLeg[] | null): string | null {
  if (!legs || !legs.length) return null;
  const first = legs[0];
  // 「玩法 · 选项」;只有一半时就显示那一半(真人常只给 Selection,老虎机两个都没有)
  const head = [first.betType, first.selection].filter(Boolean).join(' · ');
  if (!head) return legs.length > 1 ? `${legs.length} 注` : null;
  return legs.length > 1 ? `${head} 等 ${legs.length} 注` : head;
}

/** 赔率一行:`2.10(Decimal)`。制式缺失时只给数字 —— 制式是对方选填的。 */
export function oddsLine(leg: RoundInfoLeg): string | null {
  if (!leg.odds) return null;
  return leg.oddsType ? `${leg.odds}(${leg.oddsType})` : leg.odds;
}

/** 老虎机那一行:`0.5 × 20 线`。两格缺任一就不显示 —— 只有一半说明不了任何事。 */
export function linesLine(leg: RoundInfoLeg): string | null {
  if (!leg.betPerLine || !leg.lines) return null;
  return `${leg.betPerLine} × ${leg.lines} 线`;
}

// ── 抽屉里「这一格为什么是空的」(2026-09-15 T04 · 盘点 #22)──────────────────

/**
 * 我方**真的在收**局内明细 / 启动来源的供应商。今天只有 EliteHubz 钱包在下注行上写
 * `roundInfo` / `betIp` / `betDevice`;cryptogame 钱包两样都不写(启动时也不传来源)。
 *
 * 为什么要分:原来两家共用一句「供应商未提供本局明细 —— 对方文档写明 optional」,
 * 对 cryptogame 是**错归因** —— 是我方没接,运营照着去找供应商只会白跑一趟。
 * `test/roundsExportPendingT04.test.ts` 钉着这两个名单与两家钱包写侧对得上 ——
 * 哪天 cryptogame 也开始写了,那条会红,提醒回来改这两句话。
 */
const ROUND_INFO_INGESTED: ReadonlySet<string> = new Set(['elitehubz']);
const LAUNCH_SOURCE_RECORDED: ReadonlySet<string> = new Set(['elitehubz']);

/** 三方局没有局内明细时,抽屉里那句说明。 */
export function roundInfoAbsentNote(provider: string | null | undefined): string {
  if (provider && ROUND_INFO_INGESTED.has(provider)) {
    return '供应商未提供本局明细 —— 这一格由对方选填(对方文档写明 optional),不是我方漏存。';
  }
  return '这家供应商的局内明细我方暂未接入,所以这里没有玩法、选项与赔率;不是对方漏发。';
}

/**
 * 三方局没有启动来源(IP / 设备)时,抽屉里那一格写什么。
 * 返回 `null` = 这家启动时是记录的,这一局缺值就画「—」(老局 / 启动记录没对上);
 * 返回一句话 = 这家启动时根本不记,空着会被读成数据坏了。
 */
export function launchSourceAbsentNote(provider: string | null | undefined): string | null {
  if (provider && LAUNCH_SOURCE_RECORDED.has(provider)) return null;
  return '该供应商启动时未记录';
}

// ── 有效投注额(PO 2026-09-13 拍板选 A)──────────────────────────────────────

/**
 * **有效投注额 = |派彩 − 投注|**,即该局净输赢的绝对值。
 *
 * PO 2026-09-13 在三个口径里选的 A,与对照件(别家平台导出的大额注单表)同口径。
 * 实测对照:`投注 20000 / 派彩 39000 → 19000`、`投注 100 / 派彩 0 → 100`、
 * **`投注 1000 / 派彩 1000(和局退回)→ 0`**。
 *
 * ⚠️ **待结算的局返回 `null`,不返回 0。** 派彩还没发生时,「有效投注额是 0」是一句假话 ——
 * 它与「和局退回、有效投注真的是 0」在页面上会长得一模一样,而那两件事运营要分开看。
 * 判「结算了没有」由调用方传 `settled` 进来:这一层不认识状态机
 * (状态口径的唯一来源是 `adminRoundSpec.roundStatusKey`,不在这里判第二遍)。
 *
 * ⚠️ **这个口径不进任何发放判定。** 返水 / 打码 / 佣金各有各的营业额口径,
 * 本函数只喂后台那一页与导出。页面上要写明「此列口径 = |净输赢|」,
 * 否则与返水的数字对不上时,看到的人只会得出「平台算错了」(PRD §3.3)。
 */
export function effectiveStakeCents(
  betCents: bigint,
  payoutCents: bigint,
  settled: boolean,
): bigint | null {
  if (!settled) return null;
  const net = payoutCents - betCents;
  return net < 0n ? -net : net;
}
