/**
 * 报表视图注册表 —— 租户侧与平台侧各一份,**这是「几个视图」这个数字的唯一事实源**。
 *
 * 为什么从组件里搬出来:2026-08-03 与 08-04 各查出一次「文档写七视图、实际八个」的漂移,
 * 而清单本身一直躺在 `ReportsClient.tsx` 里 —— 它是 client 组件,文档守卫引不动它,
 * 于是数量只能靠人手抄。**手抄的数字必然漂**,与定时任务那条(「已挂 21 个 job」实际 23)同型。
 *
 * 搬出来之后:组件从这里渲染分段器(不许再自己写一份),文档守卫从这里取真值。
 * 与调度器那条纪律一致 —— **清单来自注册表,谁都不许手抄**。
 */

export interface ReportView {
  value: string;
  label: string;
}

/** 平台操作员的跨租户经营分析视图(租户财务视图为 tenantOnly,平台看这些)。 */
export const PLATFORM_REPORT_VIEWS: ReportView[] = [
  { value: 'overview', label: '经营大盘' },
  { value: 'pbridge', label: '平台毛利桥' },
  { value: 'monthly', label: '月度可结算 GGR' },
  { value: 'quality', label: '运营质量对比' },
  { value: 'rtp', label: '游戏 RTP 异常' },
  { value: 'concentration', label: '集中度趋势' },
  { value: 'fundflow', label: '充提质量' },
  { value: 'exposure', label: '风险敞口' },
  { value: 'growth', label: '成长曲线' },
  { value: 'market', label: '市场分布' },
];

/** 租户侧财务/运营视图。 */
export const TENANT_REPORT_VIEWS: ReportView[] = [
  { value: 'overview', label: '经营大盘' },
  { value: 'bridge', label: '资金毛利桥' },
  { value: 'flow', label: '资金流转化' },
  { value: 'players', label: '玩家价值' },
  { value: 'retention', label: '留存分析' },
  { value: 'roi', label: '活动 ROI' },
  { value: 'loyalty', label: '忠诚度成本' },
  // **只加租户侧**:渠道是租户自己的运营机密(哪个频道在给他导流),平台跨租户看
  // 既无监管用途、又多开一个隐私面。加错到上面那张平台清单里是个真风险,守卫钉住。
  { value: 'channels', label: '渠道效果' },
];
