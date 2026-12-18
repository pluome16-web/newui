import { createHash } from 'node:crypto';
// 序列化本体在零依赖叶子里(客户端也要用,而本文件引了 node:crypto)。
// **仍然只有一份实现** —— 这里只是再导出,既有 import 路径不受影响。
import { canonicalJson } from './canonicalJson';

export { canonicalJson };

// 稳定 JSON 序列化 + 内容指纹。**全站只有这一份实现。**
//
// 2026-08-02 从 `promoRules.ts` 抽出(原文一字未改,行为等价 —— 营销侧的 contentHash
// 驱动版本 bump 与幂等键,值变一位就会让「改版后第一批用户静默拿不到奖金」复活)。
// 抽出的理由:统一审批闸也要给 payload 取指纹,而**两份稳定序列化必然漂移,且漂移是静默的**
// —— 两边算出不同的哈希时,不报错,只是去重键对不上、内容指纹比不中,表现为
// 「同一笔提现能提交两次审批」或「活动改了内容审批却没作废」。

/** 规范化后取 sha256。键序不同、语义相同的两个对象哈希必须相等。 */
export function stableHash(v: unknown): string {
  return createHash('sha256').update(canonicalJson(v)).digest('hex');
}
