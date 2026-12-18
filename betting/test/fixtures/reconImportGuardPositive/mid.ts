// 正控夹具(reconExceptionImportGuard.test.ts 专用)—— **不是真实业务代码**。
// 充当「中间文件」:自己不碰记账执行层的名字,但 import 了它。
import { postJournal } from '../../../src/lib/ledger';

export function relayLedger() {
  return typeof postJournal;
}
