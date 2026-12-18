import { createHash } from 'node:crypto';
import { DomainError } from './domainError';
import { maskEmail, normalizeEmail } from './passwordResetSpec';

// 客服解绑玩家邮箱的**执行前复检口径**(2026-09-20,T16,
// PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.6)。
//
// 纯层、无 IO —— 判定要能喂真实数据形状跑一遍,而不是靠 grep 源码证明
// (change-discipline ②ˣ:字符串还在,但它指的东西变了)。`emailVerify.ts` 只把结论变成异常。
//
// ── 为什么需要复检 ──────────────────────────────────────────────────────────
// 解绑挂上审批闸之后,提交到执行之间可能隔几天。期间玩家自己换了绑定邮箱、
// 或别的客服已经解过一次 —— 照旧执行的形态是:
//  · 已经没有邮箱了 → 仍然清空一次,并写一条 `before: null` 的审计 + 给玩家发一封
//    「你的邮箱被客服解绑了」的站内信。玩家没有邮箱可丢,却收到一次惊吓,而日志里
//    这条与真实解绑长得一模一样(事后追责分不出来);
//  · 换成了新邮箱 → 解掉的是**提交人从没看过的那一个**。审批人批的是「解绑 a**@x.com」,
//    执行掉的是 b**@y.com,账面上一切正常。
// 所以两样都拒:不解绑、不写审计、不发通知,请求落 FAILED 并说清原因。
//
// 「已没有邮箱」这一档对**直接路径**(闸关着)同样生效 —— 路由那侧虽然先判过一次,
// 但那是事务外的读;把复检下沉到唯一实现里,以后新增入口不会各漏一次。
//
// ── ⚠️ 「变没变」必须按指纹判,**不能按脱敏值判** ────────────────────────────
// 第一版拿审批单里那个脱敏值(`maskEmail`:前 2 个字符 + 域名)当判据,而它
// **认不出同前缀同域名的更换** —— `alice@gmail.com` 与 `alan@gmail.com` 脱敏后
// 一模一样。那不是小概率:同一家邮箱服务本来就是常态,前两个字母撞上也很常见,
// 而失败方向是**放行**(解掉一个没人看过的邮箱),没有任何信号。
// 这条是 T16 的行为用例当场抓到的 —— 用例里两个夹具邮箱恰好同前缀同域名。
//
// 所以 payload 里多存一个**指纹**:`sha256(玩家 id + ':' + 规范化邮箱)` 取前 32 位十六进制。
//  · **仍然不存明文**(审批单长期留库,这是那条要求的全部内容);
//  · **按玩家 id 加盐**,一张全局彩虹表查不动 —— 拿到库的人要逐个玩家去猜,
//    而那件事他对着脱敏值本来就做得到,所以没有引入新的暴露面;
//  · 脱敏值**留着**,但只用于摘要与拒绝文案里那句人话(「提交时是 …,现在是 …」)。

export class EmailUnbindError extends DomainError {}

/** 复检时看到的玩家。null = 查不到(被删了,或不属于这个租户)。 */
export interface UnbindTarget {
  id: string;
  email: string | null;
}

/** 提交那一刻定格的邮箱身份。`fingerprint` 是判据,`masked` 只进文案。 */
export interface UnbindExpectation {
  masked: string | null;
  fingerprint: string | null;
}

/**
 * 邮箱指纹:**按玩家 id 加盐的 sha256**,不可逆。空邮箱返回 null。
 *
 * 只用来回答「还是不是同一个地址」这一个问题,所以截断到 32 位十六进制(128 bit)——
 * 碰撞概率与本项目其它锚同量级,而这不是签名,没有抗构造需求。
 */
export function emailFingerprint(userId: string, email: string | null | undefined): string | null {
  const s = normalizeEmail(email);
  if (!s) return null;
  return createHash('sha256').update(`${userId}:${s}`).digest('hex').slice(0, 32);
}

/**
 * 执行前复检。返回 null = 可以解绑;否则返回**给人看的**拒绝原因原文。
 *
 * @param cur 事务内读到的玩家(已按租户作用域查);null = 查不到
 * @param expect 提交那一刻定格的邮箱身份。`undefined` = 直接路径,不比对
 *   (闸关着时路由刚读过库,中间没有挂起期)
 */
export function unbindRecheck(cur: UnbindTarget | null, expect?: UnbindExpectation): string | null {
  if (!cur) return '该玩家已不存在,或不属于本租户,解绑未执行';
  if (!cur.email) return '该玩家已没有绑定邮箱(可能玩家自己解绑了,或已有人解过),解绑未执行';
  if (expect === undefined) return null;
  // **按指纹判,不按脱敏值判**(见文件头):脱敏值认不出同前缀同域名的更换。
  if (emailFingerprint(cur.id, cur.email) === expect.fingerprint) return null;
  const now = maskEmail(cur.email);
  return `该玩家的绑定邮箱已经变了(提交时是 ${expect.masked ?? '未绑定'},现在是 ${now ?? '未绑定'}),解绑未执行,请核实后重新提交`;
}
