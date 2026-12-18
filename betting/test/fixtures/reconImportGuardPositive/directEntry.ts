// 正控夹具(reconExceptionImportGuard.test.ts 专用)—— **不是真实业务代码**。
// 模拟「对账差错台文件直接 import 记账执行层」这一跳,用来证明守卫的 BFS
// 挡得住最简单的那种违规(哪怕只挡这一跳,也必须先证明它挡得住)。
import { postJournal } from '../../../src/lib/ledger';

export function useLedgerDirectly() {
  return typeof postJournal;
}
