// 配置保存的**结果解读**(战役「风控与审计整改」T13b)。**纯函数、无 IO、无 `server-only`** ——
// 后台九个表单页与审批设置卡都要解读同一份响应,各写一段的形态是「有一处漏了」:
// 那一页的运营看到「已保存」,而他改的那几项其实在等别人批准、页面上的值还是旧的,
// 他只会再点一次保存(而第二次会被「已有一张在等批」整次拒绝,更像系统坏了)。
//
// 判据一句话:**凡是调 `PUT /api/admin/tenant` 或 `PUT /api/admin/approvals/config` 的页面,
// 保存成功之后都要把响应交给这个函数,并按它说的提示。**

/** 转审批的那一项(服务端已经把中文名与展示串算好了,前端不再翻译路径)。 */
export interface PendingRelaxItemView {
  path: string;
  label: string;
  from: string;
  to: string;
}

/**
 * 一项在给人看的那句话里长什么样。**审批页摘要与这里的保存提示共用它**
 * (`controlRelaxSpec.relaxSummaryText` 也调这一份)—— 各写一遍的形态是
 * 「审批页说『出款密钥将被更换』、保存提示说『出款密钥 *** → ***』」。
 *
 * **`from` 是空串 = 这一项刻意不展示改前值**:今天只有出款密钥走这一档(PRD 要求审批页
 * 只显示「出款密钥将被更换」,连密文都不给看)。空串不会从 `fmtValue` 里自然产生
 * (它把空字符串渲染成「(空)」),所以拿它当哨兵是安全的。
 *
 * ⚠️ **这个函数住在这里,不住在 `controlRelaxSpec.ts`**:这一份要被客户端组件 import,
 * 而 `controlRelaxSpec` 的引用闭包上有 `approvalSpec → stableJson → node:crypto` ——
 * 浏览器打不进 `node:` 内置模块,`next build` 会直接失败(typecheck 与单测都不报,
 * `test/clientBundleSafety.test.ts` 是专门为这类挡的,本单开发时当场红过一次)。
 */
export function relaxItemText(i: { label: string; from: string; to: string }): string {
  return i.from === '' ? `${i.label}${i.to}` : `${i.label} ${i.from} → ${i.to}`;
}

/** 两个配置保存接口的响应里,与「放松管控」有关的那几样。其余字段各页自己用。 */
export interface TenantSaveResponse {
  /** 本次真正生效的叶子路径。 */
  applied?: string[];
  pendingApproval?: {
    id: string;
    requiredCount: number;
    items: PendingRelaxItemView[];
    /** 「等谁批」的成句提示(服务端按 `waitingForText` 算好,响应里仍带着)。
     *  **这里的保存提示刻意不用它**(战役 TW5,PO 2026-09-21 定):点名的名单里会有被强制两步验证挡在后台外、
     *  实际批不了的账号,句子还长得读不完 —— 提示只说人数,「等谁批」运营到审批页看。 */
    approverHint?: string;
  } | null;
  /** 走了「再也凑不齐」的单人防锁死出口时,一句说明(服务端算好的)。 */
  soloExitNotice?: string | null;
}

export interface SaveFeedback {
  /** `success` 用绿色提示,`warning` 用黄色 —— 有东西在等批准时不能说「已保存」了事。 */
  level: 'success' | 'warning';
  text: string;
  /** 有没有东西被转成了审批单(页面据此决定要不要回读服务端的值)。 */
  pending: boolean;
}

/**
 * 把一次保存的响应翻成一句给运营看的话。
 *
 * `okText` 是这一页平时的成功文案(「提现规则已保存」之类)——只有在**什么都没转审批**时才用它。
 * 文案里**不写 markdown**(antd 的提示不解析它,会显示成字面星号)。
 */
export function describeTenantSave(data: unknown, okText: string): SaveFeedback {
  const d = (data ?? {}) as TenantSaveResponse;
  const p = d.pendingApproval ?? null;
  if (p && p.items.length > 0) {
    const appliedCount = (d.applied ?? []).length;
    // 「从多少改到多少」的渲染与审批页摘要共用一份(`relaxItemText`)——
    // 各写一遍的形态是「审批页说『出款密钥将被更换』、保存提示说『出款密钥 *** → ***』」。
    const items = p.items.map(relaxItemText).join(';');
    const head = appliedCount > 0
      ? `已生效 ${appliedCount} 项`
      : '这次没有可以立即生效的改动';
    return {
      level: 'warning',
      pending: true,
      text: `${head};另有 ${p.items.length} 项放松了管控,已提交审批,需要 ${p.requiredCount} 人批准:${items}。批准之前这几项仍是原来的值`,
    };
  }
  if (d.soloExitNotice) {
    return { level: 'warning', pending: false, text: d.soloExitNotice };
  }
  return { level: 'success', pending: false, text: okText };
}

/**
 * 保存被整次拒绝时,这条消息是不是「已经有一张放松管控申请在等批」。
 * 页面据此把它讲成一件可以等的事,而不是一个报错。
 */
export function isRelaxInFlightError(message: string): boolean {
  return message.includes('已有一张放松管控申请');
}
