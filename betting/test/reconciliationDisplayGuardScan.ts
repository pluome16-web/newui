// T17 共用展示原语两条展示守卫的**扫描器**(无 IO,纯字符串扫描)。
// `test/reconciliationDisplayGuard.test.ts` 用它们回答「这段源码 / 这次调用有没有
// 退回旧形态」。两条各自的背景见该测试文件头。

/**
 * 守卫①:「截至 / 最后核对 / 核对于」同一行不许只用取时刻的格式(`T.time`,只有
 * HH:mm:ss,没有日期)—— 调度停了两天,页面读起来仍像今天刚核过(盘点 #4)。
 * 判据:同一行文本里既有这三个词之一,又直接调了 `T.time(`。
 */
export interface StaleTimeFormatHit { line: number; text: string }

export function findStaleTimeFormatOnSnapshotLine(src: string): StaleTimeFormatHit[] {
  const out: StaleTimeFormatHit[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    if (/(截至|最后核对|核对于)/.test(text) && /\bT\.time\(/.test(text)) {
      out.push({ line: i + 1, text: text.trim() });
    }
  }
  return out;
}

/**
 * 守卫②:「账本自洽」这个统计必须经三态标签原语(`auditTriState(` 或 `<AuditTag`)
 * 判定,不许退回手写的 `level === 'ok' ? …` 三元表达式 —— 手写的话，对象数为 0 时
 * 没有任何东西会把绿色标签拦下来(盘点 #10)。
 * 判据:「账本自洽」这个词附近(前 200、后 600 字符的窗口内)出现
 * `auditTriState(` 调用或 `<AuditTag` 元素。
 */
export function usesAuditTriStateNearLedgerAuditLabel(src: string): boolean {
  const idx = src.indexOf('账本自洽');
  if (idx === -1) return false;
  const win = src.slice(Math.max(0, idx - 200), idx + 600);
  return /auditTriState\(|<AuditTag[\s/]/.test(win);
}
