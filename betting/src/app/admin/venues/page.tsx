// 场馆(游戏管理 · 场馆)。PRD `2026-09-07-rebate-venue-split` §3.2 / §3.7;战役 T05。
//
// 场馆 = **费率表的行**:每一行带一条成员规则(类别 × 厂商 / 自建分类 / 指定游戏)
// 和一个一级类别,一款游戏恰好落一行或零行。返水费率与打码贡献两张表都用这同一组行。
//
// T01 建好了表与接口,但**运营没有任何地方看得见、改得动它** —— 只有接口没有页面
// 就是「运营点不到」。这一页补上它。
import { pageGuard } from '@/lib/adminSession';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { listVenues } from '@/lib/venues';
import { VenuesClient } from './VenuesClient';

export default async function VenuesPage() {
  // 权限 `games.manage`(PRD D-13),与游戏目录、分类管理同一把钥匙 ——
  // 场馆是「游戏怎么分堆」这件事,和上架、分类同一个人管。**不新增权限键。**
  const op = await pageGuard('games.manage', { side: 'tenant' });

  // 一级类别由**服务端传下去**,不在客户端手抄一份(`game-plane/page.tsx` 是先例:
  // 手抄那一版漏了两组,而失败形态是「那一组永远选不到」且零报错)。
  //
  // ⚠️ **只列有稳定标识(`key`)的一级**:场馆行按 `categoryKey` 归属,租户/平台
  // **后建**的一级分类没有 key(`ensureBuiltinCategories` 只给内置的种 key),
  // 挂在它下面的游戏解析不出 `categoryKey` → 未归属。这是已知缺口(战役裁决 D-21,
  // 由 T02「建分类时生成标识」根因修)。**这里照实只列建得出行的那些,并在界面
  // 说明为什么**,不发明兜底 —— 静默列出一个建了也收不到游戏的选项更糟。
  // **首屏直出**(`test/adminFirstPaint.test.ts` ⑦):场馆表在服务端就查好,
  // 页面打开即是内容,不是"挂载后再拉一次"。**只直出场馆表本身** ——
  // 每行「收着几款」要遍历整份游戏目录,慢得多,那一列仍然在客户端后填
  // (表格先出来、计数后到,比让运营盯着空白页等几秒好)。
  const [maps, venues] = await Promise.all([
    loadCategoryMaps(op.tenantId!),
    listVenues(op.tenantId!),
  ]);
  const categories = [...maps.byKey.entries()]
    .map(([key, c]) => ({ key, id: c.id, label: c.label, sortOrder: c.sortOrder }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
  const keyedCount = categories.length;
  const totalCount = maps.categories.length;

  return <VenuesClient initialVenues={venues} categories={categories} keyedCount={keyedCount} totalCount={totalCount} />;
}
