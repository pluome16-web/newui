import { POST as singleActionPOST } from '@/app/api/integrations/elitehubz/wallet/[action]/route';

// EliteHubz **批量回调**的两段路径兜底入口(2026-09-15,战役「三方游戏修复」T01 · 契约对照 K-03,裁决 D-258 ③)。
//
// 对方文档五个批量地址都是两段路径:`/batch/deduct` `/batch/win` `/batch/promowin` `/batch/refund` `/batch/complete`
// (v1.20.2 第 1934 / 2066 / 2198 / 2314 / 2430 行)。我方原来只有单段的 `wallet/[action]`,
// 两段路径进不了任何入口 → Next.js 404 网页:不是 906、不进任何计数,对方批量派彩 / 退款时玩家的钱进不来而我方零信号。
//
// **这里不自己写任何一道闸**:整个请求原样交给单段入口,动作名换成 `batch/<动词>`。于是
// ① 可用性 / IP 白名单 / 验签 / 时间戳 / 非 JSON / 生产测试交易这些拒绝分支,**与单段入口是同一份代码**,
//    入站拒绝计数自然覆盖;
// ② 验签通过之后落进单段入口 switch 的 `default` → 906 UnsupportedAction + 「未实现动词」计数(`batch/<动词>`)。
// 在这里另写一套闸的话,两个入口的鉴权迟早分叉,而分叉的那一半没有任何报错。
// 批量接口我方**不实现**(对方是否会走批量在去函里问);要实现时在单段入口加 case,本文件不动。

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: { action: string } }) {
  return singleActionPOST(req, { params: { action: `batch/${params.action}` } });
}
