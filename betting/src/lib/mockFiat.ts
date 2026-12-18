// 模拟法币通道(`mock-fiat-bank`)的生产开关 —— 判定只此一处(PRD funds-entry-and-internal-control §3.8,T18)。
//
// 模拟通道是开发阶段做的「模拟银行」:玩家侧不带 gateway 的法币建单 + 只凭 PAYMENT_WEBHOOK_SECRET 验签的
// 模拟回调,后者按回调里写的任意金额给这类单入账。它没有任何生产闸,所以**默认关**;
// 只在开发机与 E2E 的环境里设 ENABLE_MOCK_FIAT=1。SGPay 真实通道不经过这里。
//
// 只认 '1'(与 ALLOW_TESTNET_DEPOSITS 同形):'true' / 'yes' / 空串 / 未设置一律是关 ——
// 一个开关的「开」如果有五种写法,运维在 secrets 里写个 'true' 就悄悄把口子开了。
// 无 server-only:单测直接喂 env 跑真值表(纪律 ②ˣ)。

export function mockFiatEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.ENABLE_MOCK_FIAT === '1';
}

/** 关着时玩家建模拟单的拒绝文案。玩家会看到:不提通道名与环境变量,说得出下一步。 */
export const MOCK_FIAT_DISABLED_MESSAGE = '该品牌未开放法币充值,请联系在线客服';
