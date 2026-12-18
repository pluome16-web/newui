/**
 * 排除名单**下方那张列表**的行 —— 返水排除名单与打码排除名单两页共用(T101,2026-09-09)。
 *
 * ── 为什么要有这个文件 ─────────────────────────────────────────────────────
 * 改造之前,两页的排除名单是**靠多选下拉把值渲染成标签**的,而标签上那个名字要拿
 * 游戏码去 `options`(整份游戏目录)里查 —— 目录是**点开下拉才懒加载**的。
 *
 * ⚠️ **勘误(2026-09-09,同日实测后改写)**:本段原写「目录没加载 / 那款游戏下架撤授权后,
 * 那条排除**彻底看不见**,而它仍然在生效」。**那句话是假的,别再传下去** ——
 * rc-select 对匹配不到选项的值会拿**值本身**当标签(`rc-select/lib/Select.js`:
 * `label: item.label ?? item.value`),所以那种情况下框里仍然是一个写着**裸游戏码**的标签。
 * 实测(改动前那个提交 + `next dev`,配 `["limbo","cg:retired-2099","coinflip"]`):
 * 框里三个标签,原文就是这三个码,一条都没少。
 *
 * **旧写法真正的三条毛病,没有一条是「看不见」**:
 *   ① **裸码没有身份**:「目录还没加载」与「这款已经不在目录里」渲染出来一模一样(都是裸码),
 *      运营分不出该等一下还是该处理 —— 而后者是要动手的(那条排除仍然留着);
 *   ② **没有一处说「被排除会怎样」**,而返水与打码的语义并不相同;
 *   ③ **计数是第二个来源**(「已排除 N 款」那句只在 `games === null` 时渲染),
 *      与框里看得见的标签各算各的。
 *
 * ⚠️ PO 那次「配 3 款只看见 2 个」**不在这三条里**:指挥官核过库里三条都在,最可能是
 * **初值滞后**(页面在第三款加进去之前就加载了)。**本单不修那个** —— 下面这张表读的是
 * 同一份服务端初值,初值旧的话它同样少一行。
 *
 * 🔴 **这里的承重点只有一条:行从「值」来,不从「选项」来。**
 * `codes` 进去几个,出来几行 —— 目录是 `null`(一次都没加载)也一样,查不到名字就
 * 把游戏码本身摆出来。**绝不按目录过滤**:藏起来的话「已排除 N 款」与列出来的行数
 * 对不上,而那正是运营会读成「界面坏了」的形态(场馆页「游戏例外」板块同一条口径)。
 *
 * ⚠️ 判定放在这里而不是组件里,是因为组件引 antd、测试 import 不动它 ——
 * 留在组件里就只能 grep 源码,而 grep 证明不了「目录没加载时到底列不列得全」。
 */

/** 目录里的一款游戏(下拉选项的来源;`null` = 整份目录还没取回来)。 */
export interface CatalogGame { code: string; name: string }

/** 下方列表的一行。 */
export interface ExcludedGameRow {
  /** 排除名单里存的那个游戏码。**任何情况下都显示得出来**,它是这一行的身份。 */
  code: string;
  /** 目录里查得到的游戏名;查不到 = `null`(界面显示裸码)。 */
  name: string | null;
  /** 目录里此刻找得到这个码吗。`false` 有两种成因,靠 `catalogLoaded` 分辨。 */
  inCatalog: boolean;
  /** 整份目录取回来了吗。**「还没加载」与「加载了但没有这款」是两回事**,文案不一样 —— 前者说「目录还没加载」,后者说「已不在游戏目录里」。混成一句的话,页面一打开就会对着每一条喊「这款下架了」。 */
  catalogLoaded: boolean;
}

/**
 * 把排除名单的**值**摊成列表行。`games === null` = 目录还没加载。
 *
 * 重复的码只出一行:表格的行键是游戏码,重了的话 antd 拿同一个键认两行,
 * 删掉其中一条会连着另一条一起动(而计数与行数仍然对得上 —— 计数取的是返回的行数)。
 */
export function excludedGameRows(
  codes: readonly string[],
  games: readonly CatalogGame[] | null,
): ExcludedGameRow[] {
  const catalogLoaded = games !== null;
  const nameByCode = new Map((games ?? []).map((g) => [g.code, g.name]));
  const seen = new Set<string>();
  const rows: ExcludedGameRow[] = [];
  for (const code of codes) {
    if (typeof code !== 'string' || code === '' || seen.has(code)) continue;
    seen.add(code);
    const name = nameByCode.get(code);
    rows.push({ code, name: name ?? null, inCatalog: name !== undefined, catalogLoaded });
  }
  return rows;
}

/**
 * 往名单里加一款。**已经在里面就原样返回同一个数组**(引用相等)——
 * 调用方据此告诉运营「这款已经在名单里了」,而不是静默什么都没发生。
 */
export function withExcluded(codes: readonly string[], code: string): readonly string[] {
  return codes.includes(code) ? codes : [...codes, code];
}

/** 从名单里移除一款(同一个码写了两遍的话一起移除 —— 列表上它本来就只有一行)。 */
export function withoutExcluded(codes: readonly string[], code: string): string[] {
  return codes.filter((c) => c !== code);
}
