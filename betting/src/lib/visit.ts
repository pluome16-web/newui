import 'server-only';
import { cookies } from 'next/headers';
import { VISIT_COOKIE, isValidVisitId } from './acquisitionSpec';

/**
 * 取**本次访问**标识(事件仓一期,2026-08-04)。cookie 由 middleware 种,见 `acquisitionSpec.VISIT_COOKIE`。
 *
 * 三种情况返回 null,**都是正确结果、不是失败**:
 *  ① 不在请求上下文里 —— 定时任务、扫链进程、出款签名器发出的事件
 *    **本来就不属于任何一次访问**(`cookies()` 在请求外会抛,这里吞掉);
 *  ② 请求没带 cookie —— 不经页面直接打 API 的流量(脚本/爬虫),本来也不该算访问;
 *  ③ cookie 形状不对 —— 客户端可以随手改 cookie,原样落库等于让人往事件行里写任意串。
 *
 * **绝不因为取不到就报错**:埋点失败永远不该影响玩家的请求(与 beacon 同一条口径)。
 */
export function currentVisitId(): string | null {
  try {
    const v = cookies().get(VISIT_COOKIE)?.value;
    return isValidVisitId(v) ? v : null;
  } catch {
    return null; // 请求上下文之外
  }
}
