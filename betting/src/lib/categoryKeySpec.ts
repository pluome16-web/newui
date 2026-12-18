// 一级分类**稳定标识**的口径(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// 战役「返水按场馆定价」T02 · 根因修(裁决 D-21)。
//
// ── 它修的是什么 ──────────────────────────────────────────────────────────
// 内置的 8 个分类各有一个稳定 key(`egame` / `live` …),而**租户自己建的一级分类
// 一直没有 key**(`GameCategory.key` 是 `String? @unique`,只有 `ensureBuiltinCategories`
// 会写它)。旧的五层继承链里这不痛不痒 —— 没有 key 就落默认层,而默认层是有值的。
// 场馆模型没有默认层:解析不出 `categoryKey` = 未归属 = **不返水 + 打码 0%**,
// 而这对玩家是静默的少给钱。所以建分类时就把标识生成好,存量一次性回填。
//
// ── 「有没有 key」曾经被当作「是不是内置分类」的判据 ────────────────────────
// 补 key 之前,`key !== null` 恰好等价于「这是内置分类」,于是有两处直接这么写:
//   · `api/admin/game-categories/route.ts` 的 `builtin: !!c.key`(界面上的「内置」标签 +
//     删除按钮的显示条件);
//   · `api/admin/game-categories/[id]/route.ts` 的 `if (category.key) 拒绝删除`。
// **给自建分类补 key 会让这两处静默翻面**:每一个自建分类都会显示成「内置」、
// 删除按钮消失、接口拒绝时还会说一句「内置分类不可删除」——运营的能力凭空消失,
// 而 typecheck 与单测全绿(这正是 change-discipline「凭据/配置项待在原地」那一行的形态:
// A 的存在性被 B 当判据用,而改 A 的人不知道 B 在看它)。
// 所以判据改成本文件的 `isBuiltinCategoryKey`,**两处共用它**。
//
// ⚠️ **写 `GameCategory.key` 的地方只许有两处**:`ensureBuiltinCategories`(内置的 8 个)
// 与 `tenantCategoryKey`(自建的)。第三处会让下面这条「不是合成的就是内置的」判据失真,
// `test/categoryKeySpec.test.ts` 扫源码钉住。

/** 自建分类合成标识的前缀。**不许改** —— 改了等于让存量行全部被判成「内置」。 */
export const TENANT_CATEGORY_KEY_PREFIX = 't_';

/**
 * 自建一级分类的稳定标识 = 前缀 + 该分类的 id。
 *
 * 两条约束都要满足:
 * ① **不许撞内置键**(那 8 个全是纯字母,`t_` 前缀不可能撞);
 * ② `GameCategory.key` 是**全局** `@unique`(不是按租户唯一),所以生成值必须全局唯一 ——
 *    id 是 cuid,天然满足。用 label 生成的话两个租户各建一个「热门」就会撞。
 */
export function tenantCategoryKey(categoryId: string): string {
  return TENANT_CATEGORY_KEY_PREFIX + categoryId;
}

/** 这个 key 是不是本文件合成出来的(即:这是一个租户/平台自建的分类)。 */
export function isSynthesizedCategoryKey(key: string | null | undefined): boolean {
  return !!key && key.startsWith(TENANT_CATEGORY_KEY_PREFIX);
}

/**
 * 这一行是不是**内置分类**(界面上的「内置」标签、以及「不可删除」那道闸的唯一判据)。
 *
 * 定义写成「有 key **且不是合成的**」而不是「key 在 BUILTIN_CATEGORIES 里」,理由有两条:
 * · 对**存量**逐位等价 —— 回填之前库里有 key 的只有那 8 个内置行,回填之后多出来的
 *   全部带 `t_` 前缀。所以这个改动对既有数据是行为中性的;
 * · 将来加第 9 个内置分类时不用回来改这里。反过来写(照 8 个键的白名单判)的话,
 *   新内置分类会被判成「自建」→ 删除按钮亮起来 —— 而那是**放开**的方向,更危险。
 */
export function isBuiltinCategoryKey(key: string | null | undefined): boolean {
  return !!key && !isSynthesizedCategoryKey(key);
}
