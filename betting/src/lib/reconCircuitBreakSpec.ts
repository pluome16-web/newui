/**
 * 差错台熔断记录 · 纯层(T8a 第③段,战役「对账优化」)。无 IO、不带 `server-only`。
 *
 * `ReconCircuitBreak` 这张表**跨多张卡共用**(指挥官 2026-09-27 定):本卡(T8a)登记 `D01`
 * (加密充值链上勾对);下一张卡 T8b(出款反向核对 D02 · 归集反向核对 D03)会往下面两张登记表
 * 各加一条,不改判定逻辑——`ReconCircuitBreak.dimension` 统一是 `<维度前缀>:<网络>`
 * (与 `ReconRun.dimension` 同一拼法,见 `cryptoRecon.ts` 的 `dimension = \`D01:${network}\``)。
 */

/** `dimension` 前缀 → 给运营看的中文名(横幅文案用)。新维度接入时在这里加一行,不改调用方。 */
export const CIRCUIT_BREAK_DIMENSION_LABELS: Record<string, string> = {
  D01: '充值勾对',
  D02: '出款核对',
  D03: '归集核对',
  D04: '地址余额筛查与冻结检查',
  D05: '法币逐笔复核',
  D21: '法币费率核对',
};

/** 从 `dimension`(形如 `D01:ARBITRUM_SEPOLIA`)取前缀(`D01`)。没有冒号就原样返回。 */
export function circuitBreakDimensionPrefix(dimension: string): string {
  const i = dimension.indexOf(':');
  return i === -1 ? dimension : dimension.slice(0, i);
}

/**
 * 给横幅用的中文名。**未登记的前缀原样返回维度码,不隐藏、不报错** —— 横幅的职责是"如实显示
 * 有什么熔断记录",按维度码而不是按文案表登记与否来决定"显不显示";没有文案只是不好看,
 * 不该让运营看不到这条记录本身(那才是真正危险的沉默失败)。
 */
export function circuitBreakDimensionLabel(dimension: string): string {
  const prefix = circuitBreakDimensionPrefix(dimension);
  return CIRCUIT_BREAK_DIMENSION_LABELS[prefix] ?? prefix;
}
