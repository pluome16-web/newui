// 「审批待办」(`/admin/approvals`)与「审批设置」(`/admin/approval-settings`)两个页面
// 共用的**类型 + 取数口径**(2026-09-22 拆页时抽出)。
//
// 两页各自单独 `fetch('/api/admin/approvals/config')`(各自的挂载周期不同,拆页前也是
// 单页内一次取数供两块内容用,拆开之后自然变成两次请求 —— 配置面数据量很小,这不是
// 「同一件事两套实现」,只是同一个只读接口被两处各自取了一次)。**但响应形状与取数辅助函数
// 只许一份**,不许两个文件各自重新声明一遍 `Config` 接口 / 各写一遍 fetch+解析:那样接口
// 加字段时只有一处会被改到,另一处的类型悄悄漂掉,typecheck 还看不出来(字段各自是可选的)。

export interface Weakening {
  by: string | null;
  at: string;
  action: string;
  labels: string[];
  viaApproval: boolean;
  soloExit: boolean;
}

/** 「当前单人操作」条要渲染的东西。**由接口按运行时同一个 `requiredFor` 算好**(`lib/approvalSingleOperator`),
 *  页面只声明形状、只渲染 —— 不在浏览器里另算一份(那个文件带 `node:crypto` 的依赖链,客户端也引不进来)。 */
export interface SingleOperatorView {
  tone: 'warning' | 'calm';
  headline: string;
  detail: string;
}

export interface ApprovalConfigView {
  enabled: boolean;
  singleOperator: SingleOperatorView;
  required: Record<string, number>;
  /** `alwaysOn` = 这一类不读总开关(T15,当前只有六合彩封盘后作废);`approverCount` = 批得了这一类的在职操作员数。 */
  actions: { key: string; label: string; alwaysOn: boolean; approverCount: number }[];
  approvers: number;
  minApprovers: number;
  canEdit: boolean;
  lastChange: { by: string; at: string; meta: Record<string, unknown> | null } | null;
  /** 近 7 天放松过管控的配置保存(T13b)。原来只读最近一条,下一次正常保存就把它盖掉。 */
  weakenings: Weakening[];
}

export async function callJson(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(j?.error ?? `请求失败(${r.status})`);
  return j.data;
}

/**
 * 审批总开关关着时空态后面补的那句(T41 第 6 条):两件事分开说 —— 跟着总开关走的那几类现在直接执行;
 * 固定开启的那几类(含差错单复核关闭)不受总开关影响,照样要第二人批准。
 * 差错单那一句按事实写「命中复核条件时」:判断型关单只有严重单或差额达到差错复核门槛才进复核
 * (`reconExceptionSpec.needsReview`),一般的小额单一人即可关(本机走查 R2a 实测)—— 不写成「始终要复核」。
 */
export function gateOffNote(alwaysOnLabels: readonly string[]): string {
  const fixed = alwaysOnLabels.length > 0
    ? `;但「${alwaysOnLabels.join('」「')}」这 ${alwaysOnLabels.length} 类不受总开关影响,照样要第二人批准`
      + '(差错单的判断型关单:严重单或差额达到差错复核门槛时进复核,要第二人批准)'
    : '';
  return `(审批总开关现在是关闭的:跟着总开关走的操作都直接执行${fixed}。)`;
}
