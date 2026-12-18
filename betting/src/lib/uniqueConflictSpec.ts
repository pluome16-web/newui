/**
 * 「撞了唯一约束」到底撞的是**哪一维** —— 纯函数,无 IO、无 `server-only`
 * (后者会让 import 它的测试文件整个中止,纪律 ②ᶜ)。
 *
 * ── 为什么需要这一层(2026-09-07 C3 全仓分诊 → 2026-09-09 T06)────────────────
 * P2002 只说「撞了唯一约束」,**不说撞的是哪张表的哪一维**。而 `catch` 的作用域是
 * 「一段事务」——于是 catch 一旦罩住多于一条写入,它的语义就自动变宽,
 * 而**变宽这件事在改动处看不见**:往事务里加一条写入的人,不会去看外层 catch
 * 怎么翻译 P2002。分诊查出两处已经变宽了(注释写着「只吞幂等冲突」,
 * 实际吞的是那段事务里任何一张表的冲突),吞掉之后**不发钱、不报错、也不计数**。
 *
 * ── 三种 target 形状,一种都不能漏 ──────────────────────────────────────────
 * Prisma 的 `meta.target` 在不同版本/驱动下有三种形状,而**判错的方向是静默的**
 * (判不出来 → 当成「不是我的那一维」→ 抛出去 → 有信号;判过宽 → 当成幂等 → 静默漏发)。
 *   ① 字段名数组      `['tenantId','userId','type','periodKey']`
 *   ② 约束名字符串    `'VipReward_tenantId_userId_type_periodKey_key'`
 *   ③ 单元素数组包约束名 `['VipReward_tenantId_userId_type_periodKey_key']`
 * `register/route.ts` 那处(全仓第一个按维度判的)已经手写着 ①②,这里收成一处并补 ③。
 *
 * ── 判定方向:**认不出来一律返回 false** ────────────────────────────────────
 * 「不确定」与「不是」在这里必须同向:调用方拿 false 去 `throw`,失败因此可见。
 * 反过来把「不确定」当成「就是我那一维」的话,一次驱动升级换了 target 形状,
 * 全部冲突会静默变成「已经发过了」—— 正是这个模块要防的东西。
 */

/** Prisma 的唯一约束冲突(鸭子类型判 —— 不 import `@prisma/client`,保持零依赖可测)。 */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002';
}

/** 一条唯一索引的身份:表名 + 组成它的字段(顺序无关)。 */
export interface UniqueIndex {
  /** Prisma 模型名,与数据库表名一致(约束名以 `<model>_` 开头)。 */
  model: string;
  /** 组成这条索引的字段,**要写全** —— 少写一个会让上级索引也匹配上。 */
  fields: readonly string[];
}

/** 把 `meta.target` 摊成 token 列表;认不出来返回 `[]`。 */
function targetTokens(e: unknown): string[] {
  const t = (e as { meta?: { target?: unknown } } | null | undefined)?.meta?.target;
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === 'string');
  if (typeof t === 'string' && t) return [t];
  return [];
}

/**
 * 这个错误是不是「撞在 `index` 这一维上」的唯一约束冲突?
 *
 * **两条口径都要满足**才算命中,少一条都会放宽:
 * · 字段名形状:token 集合与 `fields` **完全相等** —— 只要求「包含」的话,
 *   一条更宽的索引(多一维)也会被认成它;
 * · 约束名形状:必须以 `<model>_` 开头 **且** 含全部字段 —— 少了前缀,
 *   `RewardGrant_tenantId_..._key` 这种别的表的约束会靠共有字段名蒙混过去。
 */
export function uniqueConflictOn(e: unknown, index: UniqueIndex): boolean {
  if (!isUniqueViolation(e)) return false;
  const tokens = targetTokens(e);
  if (tokens.length === 0) return false; // 认不出来 = 不是(fail-visible)

  // ① / ③ 字段名数组:集合相等
  const want = new Set(index.fields);
  if (tokens.length === want.size && tokens.every((t) => want.has(t))) return true;

  // ② / ③ 约束名:表名前缀 + 含全部字段
  const prefix = `${index.model}_`;
  return tokens.some((t) => t.startsWith(prefix) && index.fields.every((f) => t.includes(f)));
}

/** VIP 礼金的幂等锚 —— `VipReward @@unique([tenantId,userId,type,periodKey])`。 */
export const VIP_REWARD_UNIQUE: UniqueIndex = {
  model: 'VipReward',
  fields: ['tenantId', 'userId', 'type', 'periodKey'],
};
