import { ForgotClient } from './ForgotClient';
import { resolveTenant } from '@/lib/tenant';
import { isMailReady } from '@/lib/mailer';
import { supportWidgetParams } from '@/lib/supportIntegration';

// 找回密码(未登录可达)。**这个入口无条件存在** —— 两步验证 / 支付密码 / 客服协助
// 三条路不依赖邮件,所以整页不许按「租户配了邮件没有」来显隐。
//
// 但**页面里那两处**要按租户实情走(2026-08-30 盘点 ③-2 与 ⑧):
//
//  · **邮箱页签**:NFGG 原型要求保留三条恢复入口。租户没配邮件时显示“正在接入”并阻止提交,
//    玩家不会等待一封永远不来的信，同时页面结构不因租户能力不同而跳变。
//  · **客服兜底文案 + 移动端入口**:接了 AI 客服才说「联系在线客服」,没接就不指定入口。
//    那个面板只在租户接了 ai-support 时存在,而这句话原来是无条件显示的 ——
//    对没接的租户,它把三条自助路都走不通的人指向一个不存在的入口。
//    【勘误 2026-09-05,FP-04】原文写的是「点右下角的客服按钮」。**方位是错的**:
//    悬浮球在 <1024px 被隐藏,移动端右下角是底部 Tab 的「我的」。文案已改成不指方位,
//    同时给这一页补了移动端的客服入口(未登录页没有个人中心,此前那里一个入口都没有)。
//
// ⚠️ 这两处判的都是**租户级**事实,不泄漏任何账号信息。
// 与「不显示某个玩家有哪几条路可用」不矛盾 —— 后者是账号级,会造成账号枚举
// (第五轮复审据此砍掉过「找回页只显示可用路径」那条设计)。

export const dynamic = 'force-dynamic';

export default async function ForgotPasswordPage() {
  const tenant = await resolveTenant();
  return (
    <ForgotClient
      mailReady={tenant ? isMailReady(tenant) : false}
      supportWidget={tenant ? !!supportWidgetParams(tenant) : false}
    />
  );
}
