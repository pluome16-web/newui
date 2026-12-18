// 正控夹具(不是业务代码):直接 import 记账执行层,证明白名单守卫真的挡得住。
import { postJournal } from '../../../src/lib/ledger';

export function touch() {
  return typeof postJournal;
}
