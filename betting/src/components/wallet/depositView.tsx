// 充值页的**显示口径与话**(v2-features T07):旧站 `DepositForm.tsx` 与新版 `/v2/deposit` 共用,只有字、没有外观。
// 订单处于哪一态、二维码怎么降级、转错币怎么警告,都只在这里判一次。
import { useState, type ReactNode } from 'react';
import { formatUsd, formatCny, formatUsdCents } from '@/lib/money';
// 纯口径模块(无 IO / 无 server-only,client 安全):精确的分↔USD 换算走它,不在前端算浮点。
import { cnyToCents, fiatCentsToUsdCents, looksLikeImageUrl, qrEncodable, type SgpayPayForm } from '@/lib/sgpaySpec';
import type { CryptoAddr, SgpayOrder, TokenOpt } from './depositFlow';

// ── 链上 ────────────────────────────────────────────────────────────────

/**
 * 把可收币种说成人话:一种 → `USDT`;多种 → `USDT、USDC 或 DAI`。
 *
 * 2026-09-01 一链多币之后接口给的是一个数组。直接 `join('/')` 读起来像路径而不像
 * 「这几种都行」—— 而这句话是 F1 唯一的防线(用户拍板不做转错币检测),
 * 它读不顺就等于少一层保护。
 */
export function phraseOf(list: string[], fallback: string): string {
  const l = list.filter(Boolean);
  if (l.length === 0) return fallback;
  if (l.length === 1) return l[0];
  return `${l.slice(0, -1).join('、')} 或 ${l[l.length - 1]}`;
}

export function tokenPhrase(tokens: TokenOpt[] | undefined, fallback: string): string {
  return phraseOf((tokens ?? []).map((t) => t.symbol), fallback);
}

/**
 * 转错币种 / 转错网络的警示(2026-09-01 资金板块盘点 F1)。**这是唯一的防线**:用户拍板不做「转错币种」的链上检测,
 * 所以转错之后**系统不会发现、库里不会有记录、客服也查不到**。三条要求:
 * ① `title` 必须排在地址和复制按钮**之前** —— 玩家复制完地址就走了;
 * ② 后果写具体:真正要让玩家怕的是「查不到」;
 * ③ **不写「联系客服可以找回」**:我方没有任何自动路径能把它捞回来。
 *
 * ⚠️ 口径是 `creditedTokens`(**我们实际认的**),不是「推荐」清单(2026-09-02 第二轮盘点 #3):
 * 用推荐清单写,玩家转了一个我们其实会收的币,页面却告诉他钱没了。
 */
export function wrongTransferText(a: CryptoAddr): { title: ReactNode; body: ReactNode } {
  return {
    title: <>⚠️ 这个地址只认 {phraseOf(a.creditedTokens, a.token)},只能走 {a.label}</>,
    // 一条链可能只认一个币,也可能认好几个 —— 「这几种以外」在只有一个时
    // 读着就是错的,而这句是 F1 唯一的防线,读不顺就等于少一层保护。
    body: (
      <>
        {a.creditedTokens.filter(Boolean).length > 1
          ? <>转成<b>这几种以外</b>的币</>
          : <>转成<b>别的币</b></>}、或者转错网络,这笔钱<b>不会到账</b>,
        而且<b>系统里不会留下任何记录</b> —— 你在这一页查不到,客服也查不到。
        转之前请把交易所里的<b>币种</b>和<b>网络</b>都核一遍。
      </>
    ),
  };
}

/** 选币那一步下面的说明。`where` = 地址画在它的上面还是下面。 */
export function tokenNote(a: CryptoAddr, where: '上面' | '下面'): ReactNode {
  const n = (a.tokens ?? []).length;
  return (
    <>
      {n > 1
        ? `这几种币共用${where}同一个地址 —— 选币不会换地址,只是帮你核对。`
        : '这条链只推荐转这一种币。'}
      {a.creditedTokens.length > n && (
        <> 上面列的另外几种也会入账,只是本站当前不推荐。</>
      )}
    </>
  );
}

/** 合约地址旁边那句。这一栏只拿来核对,**不给复制按钮**:复制了往合约地址上转,钱永久丢失。 */
export const contractNote = (): ReactNode => <>这是<b>代币的合约地址</b>,用来在钱包里核对币种 —— <b>不是收款地址,别往这里转账</b>。</>;

/**
 * 「我已转账,帮我查」(2026-08-10 盘点补)。地址是**永久**的,而常规扫链只往前走 —— 隔了几天再转账,
 * 那几个块早被扫过去了,钱进不来**且零记录**。刻意**常驻**而不是「超时才出现」:做成条件出现就等于没有。
 */
export const RESCAN_TEXT = { idle: '已转账但没到账?点这里查一下', busy: '查询中…', hint: '会从链上重新核对这个地址的到账记录' };

// ── 法币订单 ────────────────────────────────────────────────────────────

/** 预计到账 USD:按订单锁定牌价精确换算(BigInt,不走浮点),认不出就不显示。 */
export function estimateUsd(cny: string, rate: string | null): string | null {
  if (!rate) return null;
  try { return formatUsdCents(fiatCentsToUsdCents(cnyToCents(cny), rate)); } catch { return null; }
}

/** 订单视图的八态。 */
export type OrderPhase = 'blocked' | 'credited' | 'failed' | 'expired' | 'redirect' | 'instruction' | 'retryable' | 'pending';

/**
 * 这张单现在是哪一态(PRD §3.7·3)。由订单字段判,**不看通道编码**;`url` / `qrCodeUrl` 已在服务端按 https 白名单清洗过。
 * `blocked`(FP-02)排在一切未到账状态之前:玩家真付了钱、报文我方读不了 → 拒绝入账,这张单不会自动补进来,
 * 「到账后会自动入账」对它是假话。没有支付信息时:下单超时 → 可重试;10105 表单丢失 → 占位,不可重试。
 */
export function orderPhase(order: SgpayOrder): OrderPhase {
  const f = order.payForm;
  if (order.creditBlocked && order.status !== 'CREDITED') return 'blocked';
  if (order.status === 'CREDITED') return 'credited';
  if (order.status === 'FAILED') return 'failed';
  if (order.status === 'EXPIRED') return 'expired';
  if (f?.url) return 'redirect';
  if (f && (f.cardNo || f.qrCodeUrl)) return 'instruction';
  return order.retryable ? 'retryable' : 'pending';
}

/** 数字怎么画由调用方定(等宽、对齐)。 */
type Num = (text: string) => ReactNode;

/** 到账之后「下单额」不再是事实,换成**实付额**;拿不到(旧单没留证据)才退回下单额,并且退回时不写「实付」二字。 */
function headAmount(order: SgpayOrder): { paid: boolean; amount: string } {
  const paid = order.status === 'CREDITED' ? order.paidAmount ?? null : null;
  return { paid: !!paid, amount: paid ?? order.requestedAmount };
}

/** 订单头两行:单号 + 金额;到账后是实际到账额,到账前是锁定牌价与预计到账。`sub` 没有就是 null。 */
export function orderHead(order: SgpayOrder, num: Num): { title: ReactNode; sub: ReactNode } {
  const { paid, amount } = headAmount(order);
  const est = estimateUsd(order.requestedAmount, order.lockedRate);
  return {
    title: <>订单 #{order.orderId.slice(0, 8)} · {paid ? '实付 ' : ''}{num(formatCny(amount))}</>,
    sub: order.status === 'CREDITED'
      ? (order.usdCredited != null ? <>已到账 {num(formatUsd(order.usdCredited))}</> : null)
      : order.lockedRate
        ? <>锁定牌价 {num(`${formatCny(order.lockedRate)}/USD`)}{est && <> · 预计到账 {num(est)}</>}</>
        : null,
  };
}

/** 每一态的说明。`redirect` / `instruction` 的说明排在支付信息之后。 */
export function orderText(phase: OrderPhase): ReactNode {
  const text: Record<OrderPhase, ReactNode> = {
    blocked: <>我们收到了这笔订单的支付通知,但其中的金额信息无法自动核对,<b>已转人工处理</b>。<b>请不要重复支付</b> —— 请联系客服并提供下方订单号,我们会尽快为你入账。</>,
    credited: '✅ 已到账,余额已更新',
    failed: '这笔订单支付失败或已被通道拒绝。若你并未付款,可直接重新发起。',
    expired: <>订单已超时。<b>若你已经付款,到账后会自动入账</b>,无需重复支付;还没付的话请重新发起。</>,
    redirect: '会在新页面打开收银台。支付完成后回到本页,到账后余额自动更新(每 5 秒刷新)。',
    instruction: '按上方信息转账,到账确认后自动入账(每 5 秒刷新)。',
    retryable: '支付信息获取失败(网络波动)。点下方按钮重试,不会重复扣款。',
    pending: <>订单处理中,请稍候。若长时间没有支付信息,<b>请勿重复下单</b> —— 请联系在线客服并提供订单号查询。</>,
  };
  return text[phase];
}

/** 离开这张单的按钮。跳转付款 / 卡号二维码两态没有:单还有效,别让玩家再下一张。 */
export const ORDER_LEAVE: Record<OrderPhase, string | null> = {
  blocked: '返回充值', credited: '再充一笔', failed: '重新充值', expired: '重新发起',
  redirect: null, instruction: null, retryable: '放弃这笔,重新发起', pending: '重新发起',
};
export const ORDER_ACT = { pay: '前往支付', payAmount: '请按此金额付款', retry: '重新获取支付信息', retrying: '重试中…', copyId: '复制单号' };

/** 实付与下单额不一致时必须明写出来(FP-01),不能只换个数字。 */
export function mismatchText(order: SgpayOrder, num: Num): ReactNode {
  if (order.status !== 'CREDITED' || order.reconStatus !== 'MISMATCH') return null;
  return (
    <>
      你实际支付 {num(formatCny(headAmount(order).amount))},
      与下单金额 {num(formatCny(order.requestedAmount))} 不一致 ——
      <b>已按实际支付金额入账</b>。如有疑问请联系客服并提供订单号。
    </>
  );
}

/** 指引型的收款信息。缺项画「—」占位,不整行消失。 */
export function payRows(f: SgpayPayForm): { label: string; value: string; copy?: string }[] {
  if (!f.cardNo && !f.cardName && !f.bankName) return [];
  const dash = (v?: string) => (v && v.trim() ? v : '—');
  return [
    { label: '收款账号', value: dash(f.cardNo), copy: f.cardNo },
    { label: '收款户名', value: dash(f.cardName) },
    { label: '收款银行', value: dash(f.bankName) },
    ...(f.bankBranch ? [{ label: '开户支行', value: dash(f.bankBranch) }] : []),
  ];
}

/**
 * 收款二维码的三级降级(FP-13,2026-09-05)。**这一格是纯二维码通道玩家唯一的付款方式** ——
 * 它挂了就等于这张单没有任何可执行的动作。
 *  ① `img`:对方给的是图片地址 → 画原图,加载失败调 `onImgError`;
 *  ② `draw`:图片加载失败 或 本来就不是图片地址 → 按这串地址**自己画一个**二维码;
 *  ③ 连画都画不了(超容量,见 `qrEncodable`)→ 只剩 `note` 与可复制的链接。
 *
 * ⚠️ ② 是**降级不是等价物**:对方给的若是「二维码图片」的地址,按地址画出来的码扫到的是那张图片的网址,
 * 不是收款码。所以 ② 必须**明写它是备用的**,并同时给出「复制链接自己打开」这条真正管用的路。
 * ⚠️ ③ 不是洁癖:`qrcode.react` 超容量是**渲染期 throw**,不拦的话表现是**整个充值页空白**。
 */
export function usePayQr(url: string): { show: 'img' | 'draw' | null; onImgError: () => void; note: ReactNode } {
  // 首渲染必须与服务端一致:初值恒为 false,失败只可能由浏览器里的 onError 置位。
  const [imgFailed, setImgFailed] = useState(false);
  const canDraw = qrEncodable(url);
  return {
    show: looksLikeImageUrl(url) && !imgFailed ? 'img' : canDraw ? 'draw' : null,
    onImgError: () => setImgFailed(true),
    note: !imgFailed && canDraw ? null : canDraw
      ? <>收款二维码图片没能加载,上面是按收款链接生成的<b>备用二维码</b>。扫不出来的话,复制下面的链接在手机浏览器里打开付款。</>
      : <>收款二维码没能显示。请复制下面的链接在手机浏览器里打开付款。</>,
  };
}
/** 二维码降级时,链接下面那句:拦住「以为没下单成功、再下一单」。 */
export const payQrKeep = (): ReactNode => <><b>请勿重复下单</b> —— 这笔订单仍然有效,付款后会自动入账;打不开就联系在线客服并提供订单号。</>;
