// 数据治理红线(2026-08-02,PRD §3.6)。**纯判定,无 IO,可单测。**
//
// ── 这是在还一笔欠账 ──────────────────────────────────────────────────────
// ADR-18 护栏 8 白纸黑字:「做第一个 AI 功能前**必须先定**:哪些用户数据可喂 LLM、
// 租户如何隔离、AI 用量如何按租户计量。等数据已管道进模型再补 = 合规灾难。」
// 管道是第一个碰到这件事的东西,所以红线落在这里,而且**落成会报错的代码**,
// 不是一段文档 —— 第六个做 AI 功能的人不会去读文档。
//
// ── 两道闸,缺一不可 ──────────────────────────────────────────────────────
// ① **构建器(主闸)**:上下文只能经 `playerContext` / `txContext` 逐字段组装。
//    产出类型里根本没有身份字段,调用方**传不进去**。真正守住红线的是这一道。
// ② **出口形态扫描(兜底)**:`scanOutbound` 在真正发出去之前扫一遍文本,
//    命中邮箱 / 手机号 / 加密地址 / 内部 ID 形态就拒绝调用。
//    它的职责是抓「有人绕过构建器手拼了字符串」,**不是识别一切个人信息**。
//
// ── 这道闸拦不住什么,必须说实话 ──────────────────────────────────────────
// 出口扫描只做**形态识别**。「张三」是一个姓名这件事,正则永远认不出来。
// 把出口吹成"能拦住一切 PII",会让下一个人放心地手拼字符串 —— 泄漏且零报错。
// 所以主闸是构建器,出口只是兜底。这句话写在这里,是为了不让它被忘掉。

/** 允许出站的玩家画像字段。**改这张表 = 改红线**,要连着 ADR-30 一起改。 */
export interface PlayerContext {
  /** 窗口内代号(`player_1`),由构建器分配 —— 真实 userId / 用户名一律不出站 */
  ref: string;
  valueBand?: string;
  lifecycle?: string;
  vipLevel?: number;
  /** 账龄(天)—— 是区间性质的派生量,不是注册时间戳 */
  tenureDays?: number;
  activeDays30?: number;
  churnScore?: number;
  /** 打码量(美元,取整)—— 聚合量 */
  wageredUsd?: number;

  // ── 2026-08-02 画像摘要批扩三项(ADR-30 同步已改)────────────────────────
  // 三项的共同判据:**全是系统生成的统计量或固定模板文案,不含任何人手输入的内容**。
  // 这是白名单能不能扩的唯一标准 —— 不是"看起来不敏感",而是"它的来源里有没有自由文本"。

  /** 五轴分数(价值/活跃/安全/奖金健康/资金黏性)。系统按配置算出来的 0-100。 */
  axes?: Record<string, number>;
  /**
   * 流失因子的人话文案(`23 天没有下注`)。
   * 由 `churnRisk.ts` 的**固定模板 + 数字**拼出来,调用方改不了模板 —— 所以不是自由文本。
   */
  churnFactors?: string[];
  /**
   * 近 90 天主玩项的标识符(`dice` / `六合彩` / `cryptogame·CG001`)。
   *
   * **注意与 PRD 措辞的一处出入**:PRD 说"品类显示名租户可自定义,所以只出 code"。
   * 实现时核对了来源 —— `preferenceTop3` 给的本来就是**游戏 code / 供应商标识符**,
   * 不是租户自定义的分类显示名(那是 `gameCategories`,不在这条路径上)。
   * 结论不变(只出标识符),但理由要写准,否则下一个人会去找一个不存在的 code 字段。
   */
  topGames?: string[];

  // ⛔ **玩家标签(`User.tags`)绝不加进来。** 它是运营在后台手打的自由文本,
  //    可能出现「张三的小号」「催过款 138xxxx」—— 字段级白名单挡不住写在自由文本里的
  //    真名和手机号。`test/llmRedact.test.ts` 有一条断言专门钉住它。
}

/** 允许出站的单笔资金明细(2026-08-02 用户拍板放宽)。 */
export interface TxContext {
  kind: 'deposit' | 'withdrawal';
  /** 美元金额(取整到分的字符串,避免浮点) */
  usdAmount: string;
  currency: string;
  /** ISO 日期(到日,不到秒)—— 到秒足以和链上记录对齐,那就等于给了交易指纹 */
  date: string;
  status: string;
}

/** 构建器的原始入参:直接传数据库行即可,由构建器负责只挑白名单字段。 */
export interface RawPlayer {
  valueBand?: string | null;
  lifecycle?: string | null;
  vipLevel?: number | null;
  tenureDays?: number | null;
  activeDays30?: number | null;
  churnScore?: number | null;
  wageredUsd?: number | null;
  axes?: Record<string, number> | null;
  churnFactors?: string[] | null;
  topGames?: string[] | null;
  // 下面这些**故意不在** PlayerContext 里:username / email / phone / telegram /
  // realName / birthday / country / ip / deviceId / depositAddress / userId /
  // **tags(运营手打的自由文本)**。传进来也不会出去 —— 这就是「类型上传不进原始行」的意思。
  [k: string]: unknown;
}

export interface RawTx {
  kind: 'deposit' | 'withdrawal';
  usdCents: bigint | number;
  currency: string;
  createdAt: Date;
  status: string;
  // address / txHash / orderId 同理:传进来也不出去。
  [k: string]: unknown;
}

/**
 * 把一行玩家数据收敛成可出站的上下文。
 *
 * `index` 决定代号(`player_1`、`player_2`…)。**代号只在本次调用内有意义** ——
 * 不要试图做成稳定映射,稳定映射就是一张化名表,化名表本身就是身份数据。
 */
export function playerContext(raw: RawPlayer, index: number): PlayerContext {
  const ctx: PlayerContext = { ref: `player_${index + 1}` };
  if (raw.valueBand != null) ctx.valueBand = String(raw.valueBand);
  if (raw.lifecycle != null) ctx.lifecycle = String(raw.lifecycle);
  if (typeof raw.vipLevel === 'number') ctx.vipLevel = raw.vipLevel;
  if (typeof raw.tenureDays === 'number') ctx.tenureDays = raw.tenureDays;
  if (typeof raw.activeDays30 === 'number') ctx.activeDays30 = raw.activeDays30;
  if (typeof raw.churnScore === 'number') ctx.churnScore = raw.churnScore;
  if (typeof raw.wageredUsd === 'number') ctx.wageredUsd = Math.round(raw.wageredUsd);

  // 五轴:只收数字,且只收认识的轴名 —— 轴名是系统枚举,收自由键名等于开了个后门
  if (raw.axes && typeof raw.axes === 'object' && !Array.isArray(raw.axes)) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw.axes as Record<string, unknown>)) {
      if (AXIS_KEYS.includes(k) && typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v);
    }
    if (Object.keys(out).length) ctx.axes = out;
  }
  // 流失因子:只收字符串、限条数与长度。**即使来源是固定模板也要限**——
  // 模板将来可能被改成含变量的形式,那时这道限制是唯一还在的约束
  if (Array.isArray(raw.churnFactors)) {
    const out = raw.churnFactors.filter((v): v is string => typeof v === 'string')
      .slice(0, 6).map((v) => [...v].slice(0, 40).join(''));
    if (out.length) ctx.churnFactors = out;
  }
  if (Array.isArray(raw.topGames)) {
    const out = raw.topGames.filter((v): v is string => typeof v === 'string')
      .slice(0, 3).map((v) => [...v].slice(0, 40).join(''));
    if (out.length) ctx.topGames = out;
  }
  return ctx;
}

/** 认识的轴名(与 `profileEngine` 的 DimensionKey + safety 对齐)。 */
const AXIS_KEYS = ['value', 'activity', 'safety', 'bonusHealth', 'stickiness'];

/** 把一笔资金流水收敛成可出站的上下文(金额/时间/币种/状态,**不带地址与单号**)。 */
export function txContext(raw: RawTx): TxContext {
  const cents = typeof raw.usdCents === 'bigint' ? raw.usdCents : BigInt(Math.round(Number(raw.usdCents)));
  return {
    kind: raw.kind,
    usdAmount: (Number(cents) / 100).toFixed(2),
    currency: String(raw.currency),
    date: raw.createdAt.toISOString().slice(0, 10),
    status: String(raw.status),
  };
}

// ── 出口形态扫描(兜底闸)──────────────────────────────────────────────────

/**
 * 各形态的识别规则。**每条都要说得出"它长什么样"** ——
 * 说不出形态的东西(如姓名)不属于这道闸,别在这里假装能拦。
 *
 * ⚠️ **顺序是承重的:从最具体排到最笼统。**
 * 写守卫时实测:uuid `550e8400-…-446655440000` 尾段是 12 位连续数字,
 * 会先被「手机号」那条笼统规则命中 —— 拦是拦住了,但报给运营的原因是错的
 * (「上下文里出现了手机号」,而实际是内部订单号)。**一个说错原因的拦截,
 * 会把排查引到完全错误的方向**,所以具体形态必须排在笼统形态前面。
 */
const SHAPES: Array<{ kind: string; re: RegExp; hint: string }> = [
  { kind: '邮箱', re: /[\w.+-]+@[\w-]+\.[\w.-]+/, hint: '邮箱地址' },
  { kind: '交易哈希', re: /\b0x[a-fA-F0-9]{64}\b/, hint: '链上交易号' },
  { kind: 'EVM 地址', re: /\b0x[a-fA-F0-9]{40}\b/, hint: '以太坊系地址' },
  { kind: 'TRON 地址', re: /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/, hint: '波场地址' },
  { kind: 'BTC 地址', re: /\b(bc1[a-z0-9]{25,62}|[13][1-9A-HJ-NP-Za-km-z]{25,34})\b/, hint: '比特币地址' },
  // 内部主键:cuid 与 uuid。**它们是跨系统的身份锚**,
  // 出去了就等于给了对方一把能和别处数据对齐的钥匙。
  //
  // **长度写成区间而不是精确 25**(写守卫时当场查出):本项目 cuid 实测 25 位,
  // 但一道兜底闸按精确长度匹配的话,差一位的 ID 形态就整个溜过去 ——
  // 而兜底闸的存在理由恰恰是"应付没预料到的写法"。
  // 前瞻 `(?=[a-z0-9]*\d)` 要求串里至少有一个数字:真实 cuid 必然含数字(时间戳+计数),
  // 而英文单词不会 —— 少了它,`counterrevolutionaries` 这类长单词会被误判成 ID。
  { kind: '内部 ID', re: /\bc(?=[a-z0-9]*\d)[a-z0-9]{20,29}\b/, hint: '内部用户/订单 ID(cuid)' },
  { kind: '内部 ID', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, hint: '内部 ID(uuid)' },
  // 最笼统的一条放最后
  { kind: '手机号', re: /(?<![\d.])\+?\d[\d\s-]{9,17}\d(?![\d.])/, hint: '手机号' },
];

export interface ScanVerdict {
  ok: boolean;
  /** 命中的形态种类(给人看的) */
  kind?: string;
  hint?: string;
}

/**
 * ISO 日期(`YYYY-MM-DD`)。**扫描前挖掉**,理由见 `scanOutbound`。
 *
 * 挖成空格而不是空串:挖成空串会把两侧数字**接起来**,
 * 凭空拼出一个原文里不存在的长数字串(挖除反而制造命中)。
 */
const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;

/**
 * 出站前扫一遍。命中即**拒绝调用**(不是脱敏后照发)——
 * 脱敏后照发会让「有人在手拼字符串」这件事永远不被发现,而那是真正要修的问题。
 *
 * ⚠️ **先挖掉 ISO 日期再扫**(2026-08-03,大白话建活动 PRD §3.5 实测查出):
 * 「活动时间 2026-08-01 2026-08-31 …」里两个日期夹一个空格 = 21 个连续的
 * `[\d\s-]`,正好落进最笼统那条「手机号」规则的 9–17 位区间 —— 整句被拦,
 * 而且报的原因是**「出现了手机号」**。日期不是隐私,却让运营对着一个
 * 完全不沾边的理由排查(这正是 SHAPES 顺序注释里写过的那类错误)。
 *
 * 挖除只针对**说得出形态、且确定不是隐私**的东西 —— 与「说不出形态的不进这道闸」
 * 是同一条准入标准的另一面。挖完其余规则原样跑:真手机号、邮箱、地址照拦,
 * 「日期 + 手机号」混排也照拦(`test/redact.test.ts` 钉住)。
 */
export function scanOutbound(text: string): ScanVerdict {
  const scanned = text.replace(ISO_DATE, ' ');
  for (const s of SHAPES) {
    if (s.re.test(scanned)) return { ok: false, kind: s.kind, hint: s.hint };
  }
  return { ok: true };
}

/** 抛错版本。`client.complete()` 用它 —— 错误信息里**不带命中的原文**(那就是又漏一次)。 */
export function assertOutboundClean(text: string): void {
  const v = scanOutbound(text);
  if (!v.ok) {
    throw new Error(
      `上下文里出现了${v.hint},不允许发送给大模型。`
      + `请改用 playerContext / txContext 构建上下文,不要手拼字符串(数据红线见 PRD §3.6)`,
    );
  }
}
