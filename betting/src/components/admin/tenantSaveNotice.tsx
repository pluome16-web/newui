'use client';

import { message as staticMessage } from 'antd';
import { describeTenantSave, isRelaxInFlightError } from '@/lib/tenantSaveResult';

/**
 * 页面自己那份提示实例(`App.useApp()` 给的那个)。
 *
 * **有就传,没有就用静态的**(2026-09-19 T13c):antd 的**静态** `message.xxx` 在有
 * `ConfigProvider` / `App` 的页面上会在控制台留一条
 * 「Static function can not consume context like dynamic theme. Please use 'App' component instead.」——
 * 而「零 console 报错」是本仓库后台的收尾判据,一条常驻噪音会把下一个人的真报错埋掉。
 *
 * ⚠️ 这个参数是**可选**的,不是「两套写法」:`notifyTenantSave` 是普通函数、调不了 hook,
 * 所以实例只能由调用方传进来。已经在用 `App.useApp()` 的页面传它;仍在用静态 `message` 的页面
 * 本来就有那条告警(与本函数无关),先原样留着 —— 把它们一起迁走是另一单的事,已交底。
 */
export type MessageApi = Pick<typeof staticMessage, 'success' | 'warning' | 'error'>;

// 配置保存之后**怎么跟运营说**(战役「风控与审计整改」T13b)。
//
// 九个表单页 + 审批设置卡都调 `PUT /api/admin/tenant` 或 `PUT /api/admin/approvals/config`,
// 而这两个接口现在可能**只让一部分改动生效**:放松了管控的那几项被还原成旧值、转成一张审批单。
//
// 三件事合在这一个函数里,**别在页面里各写一段**(同一句话要在九个地方出现 = 一定有一处漏,纪律 ②⁷):
//  ① 什么都没转审批 → 照旧一句绿色的成功提示;
//  ② 有东西转审批了 → 一条**停留 10 秒的黄色提示**,说清「哪些已生效、哪几项在等谁批、批准前仍是旧值」,
//     并**当场重新读一遍服务端的值** —— 不回读的话表单上留着运营刚输入的新值,
//     他会以为已经改了(而再点一次保存会被「已有一张在等批」整次拒绝,更像系统坏了);
//     ⚠️ 这里**刻意不用 `Modal.info` 做阻塞确认**:静态 `Modal.xxx` 会在控制台留一条
//     「Static function can not consume context」(antd 的告警),而「零 console 报错」是本仓库后台的收尾判据,
//     一条常驻噪音会把下一个人的真报错埋掉。更要紧的是回读**不该等人点确认** ——
//     等确认意味着表单在那几秒里一直显示着错的值。实机 2026-09-19 用 Modal 时当场照到了那条告警。
//  ③ 走了「再也凑不齐」的单人防锁死出口 → 黄色提示 + 原样说出服务端给的那句话。
//
// 判据:**凡是调那两个保存接口的页面,成功分支都要调这个函数。** 守卫按页逐条钉。

/**
 * 成功保存之后的提示 + 必要时回读。
 *
 * @param data    接口返回的 `data`
 * @param okText  这一页平时的成功文案(只有什么都没转审批时才用它)
 * @param reload  重新读一遍服务端值的动作。页面有自己的加载函数就传它;
 *                没有的传 `() => window.location.reload()`(粗但一定对)。
 */
export function notifyTenantSave(data: unknown, okText: string, reload: () => void, msg: MessageApi = staticMessage): void {
  const fb = describeTenantSave(data, okText);
  if (fb.pending) {
    msg.warning(`一部分改动已提交审批,还没有生效:${fb.text}`, 10);
    reload();
    return;
  }
  if (fb.level === 'warning') msg.warning(fb.text);
  else msg.success(fb.text);
}

/**
 * 保存失败时的提示。「已有一张放松管控申请在等批」不是报错,是一件可以等的事 ——
 * 用黄色说,并且说清这次**一格都没写**(整次拒绝),否则运营会以为存进去了一半。
 */
export function notifyTenantSaveError(e: unknown, fallback = '保存失败', msg: MessageApi = staticMessage): void {
  const text = e instanceof Error ? e.message : fallback;
  if (isRelaxInFlightError(text)) msg.warning(`${text}(这次保存一项都没有写入)`);
  else msg.error(text);
}
