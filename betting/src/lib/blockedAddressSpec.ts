// 收款地址黑名单的**纯判定层**(2026-09-21,T51;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2)。
// **无 IO、无 `server-only`**:提现闸、地址簿绑定门、后台增删、单测引的是同一份口径。
//
// ── 这个文件最重要的一件事:地址规范化只有 `normalizeAddress` 一个函数 ──────────────
// 黑名单的失败形态是静默的:运营明明拉黑了,玩家换个大小写(或多敲一个空格)照样提得出去,
// 而后台列表里那一行好端端躺着。两侧各归一化一遍的话,两处代码单看都对。
// 所以**写入(后台添加)与比对(提现闸 · 绑定门 · 移除)全部经这一个函数**;
// 地址簿 `withdrawalAddresses.normalizeByFamily` 也是它的薄包装,不再有第二份算法。
//
// ── 为什么规范化住在这里,而不是继续留在 `withdrawalAddresses.ts` ──────────────────
// `withdrawals.ts → withdrawalAddresses.ts`(提现闸要读地址簿)已经是一条依赖边,
// 黑名单模块又要被这两个文件同时引用;规范化若留在 `withdrawalAddresses.ts`,
// 黑名单模块反过来要引它,就成环。把算法沉到无依赖的纯层,三方都往下引,不成环。

import { ethers } from 'ethers';
import type { AddressFamily } from './networkSpec';
import { isValidTronAddress, normalizeTronAddress } from './tronRead';

/**
 * 玩家提现 / 绑定命中黑名单时看到的话。
 *
 * **不透露「黑名单」三个字**(PRD §3.2:玩家不该知道自己的地址被列进了什么名单,更不该据此换着法子试),
 * 只说入口的名字「在线客服」、**不指方位**(FP-04:方位随屏宽变,一句话只能说一个)、不写 markdown 记号。
 * 提现闸与绑定门共用这一句 —— 各写一遍的话,两处会各自漂成不同的说法。
 */
export const BLOCKED_ADDRESS_PLAYER_MESSAGE = '该收款地址暂时无法使用,请联系在线客服';

/** 重复添加同一地址时给运营的话:合法但无效果(唯一键),不报 500、不产生第二行。 */
export const BLOCKED_ADDRESS_DUPLICATE_MESSAGE = '该地址已在黑名单中,无需重复添加';

/** 拉黑原因的长度上限。原因是内部文字,不进玩家可见话术。 */
export const BLOCK_REASON_MAX = 200;

/**
 * 审计动作名。**先用英文键**(T31 之后统一登记中文名,不阻塞)。
 * `attempt` 不带 `.rejected` —— `writeRejectionAudit` 自己追加,写在这里的是「原动作」。
 */
export const BLOCK_AUDIT_ACTION = {
  add: 'withdrawal.address_block.add',
  remove: 'withdrawal.address_block.remove',
  attempt: 'withdrawal.address_block',
} as const;
/** 被拦截的提现尝试最终落库的动作名(= `attempt` + `.rejected`)。E2E / 守卫按它查。 */
export const BLOCK_ATTEMPT_AUDIT_ACTION = `${BLOCK_AUDIT_ACTION.attempt}.rejected`;

export type NormalizeResult = { ok: true; address: string } | { ok: false; message: string };

/**
 * 规范化一个收款地址:EVM → checksum 形态,Tron → 去空白后的 base58。
 * **全站唯一的算法**(见文件头)。幂等:对已规范化的地址再调一次得到同一个值。
 *
 * 不抛异常,返回结果对象 —— 调用方各自抛自己那一族的业务错(`AddressError` / `BlockedAddressError`),
 * 纯层不认识它们。消息与旧 `normalizeByFamily` 逐字一致(既有守卫与玩家端提示不变)。
 */
export function normalizeAddress(family: AddressFamily, address: string): NormalizeResult {
  const raw = (address ?? '').trim();
  if (family === 'TRON') {
    if (!isValidTronAddress(raw)) return { ok: false, message: '无效的 Tron 地址' };
    return { ok: true, address: normalizeTronAddress(raw) };
  }
  try {
    return { ok: true, address: ethers.getAddress(raw) };
  } catch {
    return { ok: false, message: '无效的 EVM 地址' };
  }
}

/**
 * 由地址的**格式**识别网络族。识别不了(两种都不是)返回 null,后台要求运营手选。
 *
 * 顺序无所谓:EVM 是 `0x` + 40 位十六进制,Tron 是 `T` 开头的 base58check,两者互斥。
 * 走的是 `normalizeAddress` 同一套校验 —— 「识别出是 EVM」就意味着「规范化一定成功」,
 * 不会出现识别对、写入时却校验失败的中间态。
 */
export function detectAddressFamily(address: string): AddressFamily | null {
  const raw = (address ?? '').trim();
  if (normalizeAddress('TRON', raw).ok) return 'TRON';
  if (normalizeAddress('EVM', raw).ok) return 'EVM';
  return null;
}

export type BlockReasonResult = { ok: true; reason: string } | { ok: false; message: string };

/**
 * 拉黑原因:**必填**,纯空白也拒,超长拒(不静默截断 —— 截断会让运营以为写全了)。
 * 服务端每条路径都自己判一次:只在前端拦等于没拦,禁用的按钮直接打接口就绕过去了
 * (与人工调额的「调整原因」同一条判据)。
 */
export function validateBlockReason(raw: unknown): BlockReasonResult {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) return { ok: false, message: '请填写拉黑原因 —— 事后能回答「这条为什么在这儿」的只有它' };
  if (reason.length > BLOCK_REASON_MAX) return { ok: false, message: `拉黑原因最多 ${BLOCK_REASON_MAX} 个字` };
  return { ok: true, reason };
}
