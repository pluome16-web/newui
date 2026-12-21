// 画像抽屉「因子明细」里,一个因子**没有可用值**时写什么(X10 · D-706「样本不足时应写样本不足」)。
//
// 两种状态在服务层本来就分开(判据只有那一份,这里一行不判):
//   · 真没数据 —— `profileMetrics.ts` 里一笔锁定奖金都没有 → `{ noData: true }`,`formatRaw` 写 `—`;
//   · 样本太少 —— 终态 < 3 笔 → `{ insufficient: true }`,所在轴 `state: 'insufficient'`,`formatRaw` 写「样本不足」。
// 抽屉的因子行只拿到 `noData`(两种都为真)和 `raw`,所以:**所在轴是 insufficient、且 raw 不是无数据记号 `—`
// 时,原样沿用 `raw`**(就是 formatRaw 那份「样本不足」,这里不另写一份);其余一律「无数据」。
// 轴那一格的「数据不足」(抽屉 `STATE_LABEL`)PO 未让改,不动。

/** `formatRaw` 给「真没数据」写的记号(profileEngine.ts)。 */
const NO_DATA_RAW = '—';

export function factorUnavailableText(
  axisState: 'ok' | 'noData' | 'insufficient',
  f: { noData: boolean; raw: string },
): string {
  if (axisState === 'insufficient' && f.raw !== NO_DATA_RAW) return f.raw;
  return '无数据';
}
