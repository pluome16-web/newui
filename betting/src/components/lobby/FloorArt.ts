// 分类入口卡的**封面渐变**(2026-09-21 NFGG 手机首页,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `ART` 表)。
//
// ── 为什么这张表在这里,而不是在首页组件里 ──────────────────────────────────────
// 它是**内容**,不是主题:八个厅同取主题色会变成分不出彼此的八块色砖,玩家一眼看不出哪个是真人哪个是电子。
// 与游戏封面渐变(`gameGrad`)、厂商内置封面(`providers.ts` 的 `art`)同属「允许出现字面色值」的那一类,
// 所以**不随昼夜与换肤变**。首页链(`page.tsx` / `homePage.ts` / `homePageSpec.ts` / `components/home/*`)
// 里不许出现字面色值(`homePageWiring` 守卫钉着),这份表住在 `components/lobby/` 下面,与它的兄弟们放在一起。
//
// 键 = 楼层的 `iconKey`(内置分类的稳定 key)。**运营自建的分类没有 key** → 中性灰蓝,
// 版面照样成立 —— 这正是「组件里不许出现任何分类名」的另一半:没有 key 的厅也要好看。

const ART: Record<string, readonly [string, string]> = {
  live: ['#7C3AED', '#EC4899'],
  egame: ['#EA580C', '#FB7185'],
  boardcard: ['#4F46E5', '#8B5CF6'],
  fishing: ['#0891B2', '#3B82F6'],
  sports: ['#047857', '#10B981'],
  lottery: ['#0284C7', '#22D3EE'],
  cryptoindex: ['#CA8A04', '#65A30D'],
  inhouse: ['#BE123C', '#F97316'],
  hot: ['#B91C1C', '#F59E0B'],
  recent: ['#334155', '#64748B'],
};

/** 自建分类 / 未知键的中性封面。 */
const FALLBACK: readonly [string, string] = ['#1F2937', '#4B5563'];

/** 这个厅的封面渐变(CSS `linear-gradient(...)` 整串)。`deg` 由调用方给:大卡 150°、小块 145°(设计稿原值)。 */
export function floorGrad(iconKey: string | null, deg: number): string {
  const [a, b] = (iconKey && ART[iconKey]) || FALLBACK;
  return `linear-gradient(${deg}deg, ${a}, ${b})`;
}
