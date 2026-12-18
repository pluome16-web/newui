import { METRIC_KEYS, METRIC_META } from './profileMetricDefs';

// 训练集导出的**纯判定层**(地基批 4)。IO 在 scripts/features-export.ts,判定在这里 ——
// 因为下面这条判据是整个特征库里最容易被"记得"而不是被"挡住"的一件事。

/**
 * **时点正确性判据:特征日必须严格早于标签窗口起点。**
 *
 * 数据泄漏(用未来信息预测未来)是训练侧最静默的失败形态:模型在离线评估里
 * 表现极好,上线后一无是处,而中间没有任何一步会报错。它的成因往往就是
 * 「特征取的是 D 日,标签也从 D 日开始算」这么一行边界差。
 *
 * 所以这条判据**写死在导出口**,不写在文档里 —— 文档挡不住任何东西。
 */
export function leakageCheck(featureDay: Date, labelFrom: Date): { ok: true } | { ok: false; reason: string } {
  if (!(featureDay instanceof Date) || Number.isNaN(featureDay.getTime())) return { ok: false, reason: '特征日无效' };
  if (!(labelFrom instanceof Date) || Number.isNaN(labelFrom.getTime())) return { ok: false, reason: '标签窗口起点无效' };
  if (featureDay.getTime() >= labelFrom.getTime()) {
    return {
      ok: false,
      reason: `数据泄漏:特征日 ${featureDay.toISOString().slice(0, 10)} 不早于标签窗口起点 `
        + `${labelFrom.toISOString().slice(0, 10)} —— 特征里含有标签期内的信息,训出来的模型在线上一文不值`,
    };
  }
  return { ok: true };
}

/** CSV 列头:固定顺序 = 注册表顺序,**不随配置变**(列序漂移会让历史导出对不上)。 */
export function csvHeader(): string[] {
  const cols = ['tenantId', 'userId', 'featureDay', 'valueScore', 'valueBand', 'lifecycle'];
  for (const k of METRIC_KEYS) for (const w of METRIC_META[k].windows) cols.push(`${k}:${w}`);
  cols.push('label');
  return cols;
}

/** 不可回算的特征清单 —— 导出时必须随文件一起交代,否则历史行里的近似值会被当事实。 */
export function approximatedFeatures(): string[] {
  return METRIC_KEYS.filter((k) => !METRIC_META[k].pointInTimeRecomputable).map((k) => k);
}

/** CSV 单元格转义(逗号/引号/换行)。 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
