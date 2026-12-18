import crypto from 'node:crypto';
import { DomainError } from '@/lib/domainError';

/**
 * EliteHubz 协议口径(**无 IO、无 server-only** —— 单测直接喂数据跑,纪律 ②ˣ)。
 *
 * 签名、时间戳窗口、分类映射、金额换算、语言/端映射全在这一层;
 * `client.ts` / `wallet.ts` 只做接线。对方文档 v1.20;
 * 全部存疑项见 `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md`(编号引用如「清单 7」)。
 *
 * 签名算法已两次验证:① 对方文档样例复算一次命中(test/elitehubz.test.ts 固化);
 * ② 2026-08-17 staging 实调 `/providers` `/games` 返回 200。
 */

// ── 签名 ─────────────────────────────────────────────────────────────────────

/** encodeURIComponent + 十六进制小写 —— 照对方 JS 样例:`%5B` 会验签失败,必须 `%5b`。 */
function encLower(v: string): string {
  return encodeURIComponent(v).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

/**
 * 摊平成 key → string。规则来自对方样例代码(附录 Sample Code):
 * 跳过 null / 空串 / 空数组 / 空对象;**`false` 与 `0` 参与**(样例串里 `IsTest=false` 在);
 * 布尔转小写;数组下标 `[i]`(跳过的空项不占号);嵌套用 `.` 连接。
 */
function flatten(obj: unknown, prefix: string, out: Map<string, string>): void {
  if (obj === null || obj === undefined) return;
  if (Array.isArray(obj)) {
    let i = 0;
    for (const item of obj) {
      if (item === null || item === undefined || item === '') continue;
      flatten(item, prefix === '' ? `[${i}]` : `${prefix}[${i}]`, out);
      i++;
    }
    return;
  }
  if (typeof obj === 'boolean') { out.set(prefix, obj ? 'true' : 'false'); return; }
  if (typeof obj === 'number' || typeof obj === 'bigint') { out.set(prefix, String(obj)); return; }
  if (typeof obj === 'string') { if (obj !== '') out.set(prefix, obj); return; }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === null || v === undefined || v === '') continue;
      if (Array.isArray(v) && v.length === 0) continue;
      if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0) continue;
      flatten(v, prefix === '' ? k : `${prefix}.${k}`, out);
    }
  }
}

/** 排序查询串:键序数升序(JS 默认 sort,即对方样例的口径)。**摊平原始 parse 结果,不许先过 zod** —— zod 会剥掉未声明的键(如 `IsTest`),签名必然对不上。 */
export function ehSortedQuery(body: unknown): string {
  const m = new Map<string, string>();
  flatten(body, '', m);
  return [...m.keys()].sort().map((k) => `${encLower(k)}=${encLower(m.get(k)!)}`).join('&');
}

/**
 * **第二种编码口径**:空格编成 `+`,并把 `! ' ( ) *` 编码成 `%21 %27 %28 %29 %2a`(十六进制仍小写)。
 * 2026-09-15,战役「三方游戏修复」T01 · 契约对照 K-04(裁决 D-258 ⑤,PO 原文)。
 *
 * 为什么要第二种:对方文档附录四份样例里,只有 JS 样例用 `encodeURIComponent`(空格 `%20`、不编那五个字符);
 * Go 样例 `url.QueryEscape` 本机实跑:空格 → `+`,`! ' ( ) *` → `%21 %27 %28 %29 %2A`,`~` 不编 —— 与本函数一致。
 * 对方字段一律 PascalCase、C# 样例排第一,服务端很可能不是 JS;值里只要带空格(对局名、Reason、促销名),
 * 只认 JS 口径的话这一类回调全部 907。
 *
 * ⚠️ **只用于入站验签的第二次尝试**,出站签名一律仍走 `ehSortedQuery`(同一把密钥)。
 * ⚠️ C# `HttpUtility.UrlEncode` 与 PHP `urlencode` 对 `! ( ) *` / `~` 的处理与本口径**不完全相同**
 * (按两门语言标准库的已知行为,本机无两者运行环境、未实跑)—— 那两种差异由去函要签名向量确认,见 T01 回报。
 */
function encAlt(v: string): string {
  return encodeURIComponent(v)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)
    .replace(/%20/g, '+')
    .replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

export function ehSortedQueryAltEncoding(body: unknown): string {
  const m = new Map<string, string>();
  flatten(body, '', m);
  return [...m.keys()].sort().map((k) => `${encAlt(k)}=${encAlt(m.get(k)!)}`).join('&');
}

/** `Base64( HMAC-SHA256( 密钥, 排序查询串 + "|" + 毫秒时间戳 ) )` —— 文档样例一次命中。 */
export function ehSign(sortedQuery: string, tsMs: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${sortedQuery}|${tsMs}`).digest('base64');
}

/**
 * **双密钥入站验签**(T10,PRD §3.5)。主副任一通过即放行,返回命中的是哪一把;都不过 → null。
 *
 * ── 为什么要两把 ──────────────────────────────────────────────────────────
 * 只有一把时,换密钥必须**双方同秒切**:我方先改,对方还在用旧的 → 对方全部回调 907;
 * 对方先改,我方还在用旧的 → 同样全部 907。而 907 的 Message 恒空(对方码表签名错 / 站点错 /
 * 时戳过期同码),换钥那几分钟的失败**与配错了完全同形**。过渡期两把都收 = 零停机。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① **只用于入站**。出站(我方调对方 / 回调响应的 X-Sign)只用主密钥 —— 见
 *    `client.ehApiKeySecondary` 的注释,守卫钉着。
 * ② **空密钥不参与比对**。副密钥留空是常态(只有换钥过渡期才填);不排掉的话,
 *    HMAC 一个空串密钥仍会算出一个确定的签名值,等于凭空多出一把**全世界都算得出来的钥匙**。
 * ③ **恒定时间比较**。签名比对是把外部输入与我方算出的值逐字节比,`!==` 会在第一个不同的
 *    字节上短路 —— 理论上可被计时侧信道逐字节试出来。长度不同直接拒(`timingSafeEqual` 要求等长)。
 */
export type EhSignKeyKind = 'primary' | 'secondary';

export function ehVerifySign(
  sortedQuery: string,
  tsMs: string,
  presented: string,
  keys: { primary: string; secondary?: string | null },
): EhSignKeyKind | null {
  const given = Buffer.from(presented ?? '', 'utf8');
  const candidates: Array<[EhSignKeyKind, string]> = [
    ['primary', keys.primary ?? ''],
    ['secondary', keys.secondary ?? ''],
  ];
  let hit: EhSignKeyKind | null = null;
  for (const [kind, secret] of candidates) {
    if (!secret) continue; // 口径 ②:空密钥不是一把钥匙
    const expect = Buffer.from(ehSign(sortedQuery, tsMs, secret), 'utf8');
    // **不 early-return**:两把都算一遍,让「主密钥不对」与「主副都不对」耗时一致(口径 ③)。
    if (expect.length === given.length && crypto.timingSafeEqual(expect, given) && hit === null) hit = kind;
  }
  return hit;
}

/** 时间戳窗口。staging 实测 ±120 秒(±90s 收、±150s 拒);官方数值在等答复(清单 6)。 */
export const EH_TS_WINDOW_MS = 120_000;

export function ehTsWithinWindow(tsMs: number, nowMs: number, windowMs = EH_TS_WINDOW_MS): boolean {
  return Number.isFinite(tsMs) && Math.abs(nowMs - tsMs) <= windowMs;
}

// ── 分类映射(对照对方 Game Types 附录逐值核准,别再凭字面猜)─────────────────
//
// 2026-08-28 用户重排八个内置分类后重写。**这一版按 (Type, Category) 两级查一张表**,
// 而不是上一版的「细分只对 Type=1 生效」—— 上一版的后果实测可见:
// Type=4/5 完全忽略 Category,于是 181 款刮刮乐 + 63 款即时类全落进「快开」,
// 那一档 90% 名不副实,而每一处单看都对。
//
// ⚠️ **分类决定返水分组与打码范围**(`gameGroupKey` → `gamePlane` 的 groupKey),
// 错分类 = 资金口径错,不是显示问题。

export type EhMappedCategory = 'egame' | 'live' | 'boardcard' | 'fishing' | 'lottery' | 'sports';

/**
 * 每个 Type 的**默认落点**(该 Type 下没有细分规则时用它)。
 * 1 SLOT · 2 LIVE CASINO · 4 INSTANT WIN · 5 KENO · 6 FISHING。
 *
 * Type=1 的默认是电子,承接对方那个**没给名字的 Category 13**(1820 款,占目录 78%)——
 * 对方从没发过该码的对照表,想再拆只能靠 `Tags`(同步时丢掉了)或按游戏名匹配。
 */
export const EH_TYPE_CATEGORY: Record<number, EhMappedCategory> = {
  1: 'egame',
  2: 'live',
  4: 'egame',   // INSTANT WIN:刮刮乐 181 + 即时类 63,用户 2026-08-28 拍板归电子
  5: 'lottery', // KENO 默认归彩票;其下标成 Scratch Card 的走细分规则回电子
  6: 'fishing',
};

/**
 * `${Type}:${Category}` → 落点。**只写与该 Type 默认值不同的**,写全了反而看不出例外在哪。
 * 键用组合而不是单独的 Category:同一个 Category 码在不同 Type 下语义不同 ——
 * 实测 Category=4「Video Table Games」在 Type=1 下是视频桌游(→棋牌)、
 * 在 Type=2 下是真人荷官桌游(→真人),合并成一张单级表必然错一边。
 */
export const EH_TYPE_SUBCATEGORY: Record<string, EhMappedCategory> = {
  // ── Type 1 SLOT 下的例外 ────────────────────────────────────────────────
  '1:3': 'lottery',    // Keno
  '1:4': 'boardcard',  // Video Table Games(97 款,棋牌的主要来源)
  '1:5': 'boardcard',  // Black Jack
  '1:8': 'fishing',    // Fishing
  '1:9': 'lottery',    // Lottery(对方塞在 SLOT 下的 3 款)
  '1:10': 'boardcard', // Video Poker
  '1:11': 'boardcard', // Roulette
  '1:17': 'boardcard', // Baccarat
  '1:18': 'boardcard', // DragonTiger
  '1:19': 'boardcard', // HiLo
  '1:20': 'boardcard', // FishPrawnCrab
  '1:21': 'boardcard', // Sicbo
  '1:22': 'boardcard', // Sedie
  '1:23': 'boardcard', // PokDeng
  // 1:6 Arcade · 1:12 Scratch Card · 1:14 Instant 走 Type 默认(电子),不必列。
  // ── Type 5 KENO 下的例外 ────────────────────────────────────────────────
  '5:12': 'egame',     // 对方标成 Scratch Card 的 7 款 —— 刮刮乐归电子(用户拍板)
  // Type 2 LIVE 的全部 Category 都归真人,无例外;Type 4/6 同理。
};

/**
 * **逐款的例外**(游戏码 → 落点)。只在「规则表达不了」时才加,加一条要写清为什么。
 *
 * `SBOBET_101` = 对方给的唯一一款虚拟体育。它被标成 `Type=4 / Category=99`,
 * 而 99 是对方的「其他」桶 —— 把 99 整个映到体育会让将来任何一款杂项游戏都误进体育厅。
 * 所以按游戏码点名。**「体育」这一档目前就靠它一款**:真体育盘要接盘商、
 * 还要放开对方 `Type=3 SPORTSBOOK` 的同步(见 EH_TYPE_SKIP),本次没做。
 */
export const EH_GAME_CATEGORY: Record<string, EhMappedCategory> = {
  SBOBET_101: 'sports',
};

/** 明确跳过的 Type:3 SPORTSBOOK(我方无体育盘产品)· 7 斗鸡 · 8 弹珠 · 9 虚拟 · 10 彩票 · 99 其他。 */
export const EH_TYPE_SKIP = new Set([3, 7, 8, 9, 10, 99]);

/**
 * null = 不同步。**未知 Type 返回 null 而不是兜底电子** —— 调用方按「known/unknown」
 * 分别计数,unknown > 0 要在服务状况页变黄(对方加了新类型,映射表要补)。
 *
 * 查表顺序:逐款例外 → (Type,Category) 细分 → Type 默认。
 */
export function ehCategoryOf(type: number, category?: number, gameCode?: string): EhMappedCategory | null {
  if (gameCode) {
    const one = EH_GAME_CATEGORY[gameCode];
    if (one) return one;
  }
  const base = EH_TYPE_CATEGORY[type] ?? null;
  if (base === null) return null;
  if (category !== undefined) return EH_TYPE_SUBCATEGORY[`${type}:${category}`] ?? base;
  return base;
}

/**
 * 对方一份清单里**重复的游戏码**统计(2026-09-05 task-19)。
 *
 * 实测:对方 3366 条原始记录里有 **27 个游戏码出现了不止一次**,其中 25 个两条记录的
 * `Category` 还不一样(13 vs 99)。目录同步按 `externalCode` upsert,所以**后写的那条覆盖先写的**,
 * 而顺序由对方返回决定 —— 今天无害,只因为 `EH_TYPE_SUBCATEGORY` 里 `1:13` 与 `1:99` 都没登记、
 * 双双回落到同一个分类;哪天有人给其中一个配了不同分类,同一款游戏落哪个分类就变成随机的,
 * **静默、且分类决定返水分组**。在此之前没有任何东西会报出「对方给了重复码」。
 *
 * 两个数分开是有意的:
 * · `codes` —— 重复码个数。**只记数不报警**:27 个是对方常态,报了那一行就永远黄着,
 *   而一页里只要有一行永远黄的,整页就没人看了(「正常的不许黄」)。
 * · `conflicts` —— 重复码里**算出来的分类真的不一致**的个数。这才是会改变玩家看到什么的那一半,
 *   今天恒为 0,所以它变黄的那一天一定是真出事了。
 */
export interface EhDuplicateStat {
  /** 出现了不止一次的游戏码个数(不是重复的条数)。 */
  codes: number;
  /** 其中我方算出来的分类不一致的个数 —— 谁覆盖谁会改变玩家看到的分类。 */
  conflicts: number;
}

export function ehDuplicateStat(raw: Array<{ Code: string; Type: number; Category?: number }>): EhDuplicateStat {
  const seen = new Map<string, { n: number; cats: Set<string> }>();
  for (const g of raw) {
    let e = seen.get(g.Code);
    if (!e) { e = { n: 0, cats: new Set() }; seen.set(g.Code, e); }
    e.n++;
    // 「不收」也算一档:两条记录一条收一条不收,同样是「谁覆盖谁不一样」。
    e.cats.add(ehCategoryOf(g.Type, g.Category, g.Code) ?? '(不收)');
  }
  let codes = 0;
  let conflicts = 0;
  for (const e of seen.values()) {
    if (e.n < 2) continue;
    codes++;
    if (e.cats.size > 1) conflicts++;
  }
  return { codes, conflicts };
}

/** 游戏码 → 厂商码。全部 2349 款实测恒为 `{ProviderCode}_` 前缀;不带下划线的返回 null,调用方回落 `ProviderCode` 字段。 */
export function ehVendorOf(gameCode: string): string | null {
  const i = gameCode.indexOf('_');
  return i > 0 && i < gameCode.length - 1 ? gameCode.slice(0, i) : null;
}

// ── 金额(对方字符串最多 4 位小数;我方账本整数分)────────────────────────────

/**
 * 对方金额串认不出(超过 4 位小数 / 不是数字)。**业务拒绝,不是我方故障**(2026-09-15,T01 · 盘点 #31)。
 *
 * 此前这里抛裸 `Error`,钱包回调路由把它当未预期异常回 `-1 internal_error` —— 对方码表里 -1 是
 * 「我方出错」,它会一直重投同一笔,而同一个金额串重投多少次都认不出。现在是 `DomainError` 子类,
 * 路由 catch 段把它映射成 **905 BAD_PARAMETER**(参数错,终态)。
 *
 * 为什么不直接抛 `EhWalletError`:那个类定义在 `wallet.ts`,而 `wallet.ts` 引本文件 ——
 * 反引过去就是循环依赖。拉取注单那条路(`elitehubzOrders.amountCents`)按 `catch` 计 malformed,
 * 子类照样被接住,行为不变。
 */
export class EhAmountFormatError extends DomainError {
  constructor(public readonly raw: string) {
    super(`elitehubz 金额格式非法: ${raw}`);
  }
}

/**
 * 对方金额串 → 分。四舍五入(逢五进位、负数对称远离零),残差以万分位计返回 ——
 * 调用方非零时记日志(演示批不建舍入差账户,PRD §2)。超过 4 位小数**拒绝而不是截断**
 * (截断会让双方账本差出尾数,对账永远对不平 —— cryptogame 的既有口径)。
 */
export function ehToCents(amount: string): { cents: bigint; residualTenThousandths: number } {
  const m = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(amount.trim());
  if (!m) throw new EhAmountFormatError(amount);
  const sign = m[1] === '-' ? -1n : 1n;
  const tenThousandths = BigInt(m[2]) * 10000n + BigInt((m[3] ?? '').padEnd(4, '0'));
  const q = tenThousandths / 100n;
  const r = tenThousandths % 100n; // 0..99 万分位余数
  const cents = sign * (r >= 50n ? q + 1n : q);
  const residual = Number(sign * (tenThousandths - (sign < 0n ? -cents : cents) * 100n));
  return { cents, residualTenThousandths: residual };
}

/** 分 → 对方金额串(两位小数)。我方响应统一两位(清单 18a 待对方确认可收)。 */
export function ehFromCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

// ── 启动参数映射(对方附录 Language / Platform)──────────────────────────────

const EH_LANG: Record<string, number> = {
  en: 1, zh: 2, 'zh-tw': 3, my: 27, th: 160, vi: 174, id: 71, ja: 78, ko: 90,
};

/** 我方语言串 → 对方 Lang int。带地区码先整串匹配(zh-TW→3),再取主语言,认不出回落英文。 */
export function ehLangOf(language: string | undefined): number {
  const l = (language ?? '').toLowerCase();
  return EH_LANG[l] ?? EH_LANG[l.split('-')[0]] ?? 1;
}

/** 端类型:Web=1 · Mobile=2(对方 Platform 附录)。 */
export function ehPlatformOf(platform: 'web' | 'mobile' | undefined): number {
  return platform === 'mobile' ? 2 : 1;
}

// ── 归日:GMT+0 自然日(P-11)──────────────────────────────────────────────

/**
 * 对方口径的自然日 `yyyy-MM-dd`(**GMT+0**,P-11)。
 *
 * 报表接口的 `StartDate` / `EndDate`、注单落库的归日、逐笔勾对的日键、无锚入账的日累计
 * **全部**用这一把尺子。各算各的日界会差 8 小时,而那种错的表现是**金额侧完全正常、
 * 只有归属错**,一句报错都没有(2026-08-07 撞过同形)。
 *
 * ⚠️ 它 2026-09-06(T07)从 `betdata.ts` **搬到这一层**,原处改成再导出、既有引用点不用动。
 * 搬的理由:`betdata.ts` 顶着 `server-only` 的引用链,而无锚入账的日界判定是**决定钱数的
 * 纯函数**,必须能被单测 import(纪律 ②ᶜ:写了跑不起来的测试与没写是同一回事)。
 */
export function ehDateKeyUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 某个 GMT+0 日键的起点(UTC 零点)。日键 → 时刻的唯一反向换算。 */
export function ehDayStartUtc(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}
