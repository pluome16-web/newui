import 'server-only';
// 法币充值(SGPay)出岔子时**叫人**的那一层(FP-02 / FP-03,2026-09-04)。
//
// 盘点的原话:「钱是对的,但出了岔子没有任何东西叫人」。两处静默:
//   · 入账被 fail-closed 拒掉 —— 只写一条没有中文标签的审计,2 小时后连轮询都不再管它;
//   · 同一张单第二次到账 —— 回 `ok`、不入账、**不留任何痕迹**。
// 两条都不是资金错,是**信号缺失**;所以修法一律是「审计 + 站内告警 + 订单上留痕」,
// **不改任何入账判定**(那部分盘点逐条验过是对的,别顺手动)。
//
// 告警落点 = `sendToTenantOperators`(audience=OPERATORS)→ 租户后台「消息中心」
// (`/admin/notifications`,读侧 `listForOperator`)。选它而不是新造通道:
// 验签失败/IP 拒/反查配置病三条已经走这里,运营只需要盯一个地方。

import { writeAudit } from './audit';
import { sendToTenantOperators } from './notifications';
import { patchDepositMetadata } from './depositMetadata';
import { raiseFiatMismatch } from './fiatMismatch';
import type { DepositArrivalVia } from './sgpaySpec';

// 进程内去重(单实例部署;多实例下各实例各数各的,只会更吵、不会漏 —— 与
// sgpayCallback 的 countBadAndAlert 同一取舍)。**按订单去重,不按租户**:
// 每一张卡住的单都要有人去按那颗「向 SGPay 反查」,按租户折叠会把第二张单吃掉。
const ALERT_DEDUP_MS = 10 * 60 * 1000;
const alertedAt = new Map<string, number>();
function shouldAlert(key: string, now: number): boolean {
  if (now - (alertedAt.get(key) ?? 0) < ALERT_DEDUP_MS) return false;
  alertedAt.set(key, now);
  // 键含订单 id,不清理会随订单数无限长。过期项顺手扫掉(条目少,直接遍历)。
  if (alertedAt.size > 500) {
    for (const [k, t] of alertedAt) if (now - t > ALERT_DEDUP_MS * 3) alertedAt.delete(k);
  }
  return true;
}

/**
 * 入账被 fail-closed 拒掉(FP-02)。
 *
 * 玩家真付了钱、SGPay 也报了 succeeded,但报文里有一样我方读不了(缺 `actual_amount` /
 * 金额格式我方解析不了 / 锁定牌价缺失或非法 / 换算后 ≤ 0 分)—— 拒绝入账是对的,
 * **不告诉任何人**才是缺陷。SGPay 重发 5 次后放弃,2 小时后 `deposit-expire` 把单翻成
 * EXPIRED,而兜底轮询只扫 CREATED —— 这张单**退出扫描面,信号永久归零**,
 * 钱留在 SGPay 那边。
 *
 * 三件事一起做,少一件这条就白修:
 *   ① 审计留痕(排查时按订单号查得到);
 *   ② 站内告警租户运营 —— **这条才是「叫人」**,没有它前两条都要人主动去翻;
 *   ③ 在订单上写 `creditBlocked` —— 玩家端据此把「到账后会自动入账」换成
 *      「需人工处理」(对这张单前者是假话),后台也能一眼看出这单卡在哪。
 */
export async function markFiatCreditRejected(args: {
  tenantId: string; orderId: string; reason: string; via: 'webhook' | 'poll';
}): Promise<void> {
  const at = new Date().toISOString();
  await patchDepositMetadata(args.orderId, (meta) => {
    meta.creditBlocked = { at, reason: args.reason, via: args.via };
  }).catch(() => {}); // 留痕失败不许吃掉下面的告警 —— 那是本函数存在的理由
  await writeAudit({
    tenantId: args.tenantId, actorLabel: 'sgpay', action: 'sgpay.callback.creditRejected',
    targetType: 'depositOrder', targetId: args.orderId,
    metadata: { reason: args.reason, via: args.via },
  }).catch(() => {});
  if (!shouldAlert(`credit-rejected:${args.orderId}`, Date.now())) return;
  await sendToTenantOperators({
    tenantId: args.tenantId, senderLabel: '法币支付',
    title: 'SGPay 充值卡单:需人工处理',
    body: `订单 ${args.orderId} 收到了「支付成功」通知,但我方读不了报文里的金额/牌价,已按 fail-closed 拒绝入账(原因:${args.reason})。`
      + `玩家的钱很可能已经付出去了,而这笔不会自动补进来。请到「充值订单」找到这张单,点「向 SGPay 反查」按实际状态入账;`
      + `反查也拿不到就联系 SGPay 核对。⚠️ 订单 2 小时后会被标成「已超时」并退出兜底轮询,那之后只剩人工这一条路。`,
  }).catch(() => {});
}

/**
 * 同一张单第二次到账(FP-03)。**仍然不入账**(幂等是对的),但必须留痕 + 叫人。
 *
 * PO 2026-09-04 裁定:同一订单号不能二次付款 —— 所以这属于**异常事件**,
 * 不是可以静默吞掉的重放。静默吞掉等于唯一一次发现机会也没了。
 *
 * ⚠️ 只在**确实不同**时叫(单号或金额对不上);同号同额的重发是 SGPay 的正常重试,
 * 报它会让这条信号变成噪声、从此没人看(「正常的不许黄」同一条判据)。
 */
export async function noteDuplicateSgpayArrival(args: {
  tenantId: string; orderId: string; diff: string; via: DepositArrivalVia;
}): Promise<void> {
  // 留痕(`sgpayDuplicates`)+ 打标金额不符 + 审计 + 建差错单(D05 `ours_missing`,严重)**委托给唯一出口**
  // `fiatMismatch.raiseFiatMismatch`(T10b)。它绝不抛;打标写失败时它自己留失败信号(审计
  // `sgpay.mismatch.raiseFailed`)—— 改前这里是 `.catch(() => {})`,打标失败一点声音都没有。
  // 站内信**仍只在这里发**(D-540 第 6 条:告警接收面本卡不改),出口本身不再发信,免得同一件事发两遍。
  await raiseFiatMismatch({ tenantId: args.tenantId, orderId: args.orderId, reason: 'duplicate', via: args.via, diff: args.diff });
  if (!shouldAlert(`duplicate:${args.orderId}`, Date.now())) return;
  await sendToTenantOperators({
    tenantId: args.tenantId, senderLabel: '法币支付',
    title: 'SGPay 同一订单二次到账',
    body: `订单 ${args.orderId} 已经入过账,现在又收到一笔与首次不一致的到账(${args.diff})。`
      + `我方没有重复入账(这是对的),但这笔多出来的钱在 SGPay 那边是真的 —— 请与 SGPay 核对:`
      + `是玩家重复付款(要退款或人工补入),还是对方回调串了单。该单已标为「不一致」,可在充值订单页按对账状态筛出「不一致」的单,列表与详情都会多挂一个「二次到账」标记。`,
  }).catch(() => {});
}
