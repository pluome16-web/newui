// 正控夹具(reconExceptionImportGuard.test.ts 专用)—— **不是真实业务代码**。
// 模拟「对账差错台文件不直接碰记账执行层,但经一个中间文件转手」这一跳:
// 这个文件本身的 import 列表里完全没有 ledger.ts 的字样,只有守卫真的沿依赖图
// 走了两跳才抓得到 —— 用来证明守卫挡得住"间接"引用,不是只会 grep 直接 import。
import { relayLedger } from './mid';

export function useLedgerIndirectly() {
  return relayLedger();
}
