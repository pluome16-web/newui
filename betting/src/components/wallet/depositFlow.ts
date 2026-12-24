// 充值的**流程**(v2-features T07):取通道 → 取地址 / 法币下单 → 重试 → 看订单。纯逻辑,不引 React、不带外观。
// 旧站 `DepositForm.tsx`(页面与游戏内弹窗)与新版 `/v2/deposit` 共用;React 壳是 `useDeposit.ts`,显示口径与话在 `depositView.tsx`。
//
// 承重的三条(都关系到玩家的钱转去哪):
// · **地址必须与选中的链对得上**(`addrRound`):先点的那条链后回来,一律丢弃;取地址期间不留上一条链的地址。
// · **提交锁**(`submitForm.ts` 的 `once`):下单与重试共用一把,同一刻连点只发一次,**不自动重试**。
// · 两套外观只有请求函数不同(`DepositSend`)。金额、限额、汇率全由服务端判,这里不算钱。

import type { SgpayPayForm } from '@/lib/sgpaySpec';
import type { NetworkOpt } from './fields';
import { createForm } from './submitForm';

/** SGPay 通道(未启用 → 空数组,法币那一排不出现)。 */
export interface SgpayChannel { code: string; name: string; minCny: string; maxCny: string }

/** 一张 sgpay 充值订单在玩家侧的白名单形状(建单响应 / 按单查询同形)。 */
export interface SgpayOrder {
  orderId: string; status: string; requestedCurrency: string; requestedAmount: string;
  lockedRate: string | null; expiresAt: string | null;
  payForm: SgpayPayForm | null; pendingForm: boolean; retryable: boolean;
  /** 下单时选的通道(只有列表接口给)。 */
  gateway?: string | null;
  /**
   * 到账后的三样**事实**(FP-01,2026-09-04)。少声明一个字段的代价不是报错,
   * 是页面结构上取不到它 —— 少付到账后这一页曾恒显示「下单额 + 按下单额算的预计到账
   * + ✅已到账」,三句话拼起来只能读成「我那笔 ¥720 到账了,进来 $100」,而实际
   * 进来 $41.66。**同一笔充值的站内信写的是对的**,两处自相矛盾,错的是玩家正在看的这处。
   *
   * 建单响应里没有这三样(那时还没到账),所以是可选的 —— 只有列表接口会给。
   */
  usdCredited?: string | null;   // 实际到账 USD(建单响应不给)
  paidAmount?: string | null;    // 实付 CNY(同上)
  reconStatus?: string | null;   // 'MISMATCH' = 实付与下单额不一致,要明写出来
  creditBlocked?: boolean;       // 入账被 fail-closed 拒过 → 需人工处理(FP-02)
}

export interface TokenOpt { symbol: string; contract: string }

export interface CryptoAddr { address: string; token: string; tokens?: TokenOpt[]; label: string; confirmations: number; minUsd: number; network: string;
  /**
   * **我们实际认哪几个币**(2026-09-02 第二轮盘点 #3)——「转错币会怎样」那句话的口径。
   *
   * 和 `tokens` 不是一回事:`tokens` 是「推荐你转什么」(租户勾的 ∩ 平台开着的),
   * 而入账走的是平台目录**全量** —— 没勾的、平台关了充值的,转过来照样入账。
   * 用 `tokens` 写那句警告的话,页面会告诉玩家「这笔钱不会到账、系统里不会留下任何记录」,
   * 而它其实已经入账了。**防线说假话比没有防线更糟。**
   *
   * **必填,没有兜底。** 兜底回 `tokens` 的话,接口哪天漏了这个字段,页面会**静默**
   * 退回那句谎话 —— 而它看起来一切正常。宁可这一段渲染不出来,也不要它说错。
   */
  creditedTokens: string[] }

/** 四个请求:取通道 · 取地址 / 下单 / 重试 · 查漏掉的到账 · 自己最近的单。 */
export type DepositCall = 'catalog' | 'issue' | 'rescan' | 'orders';
export type DepositReply<T> = { ok: true; data: T } | { ok: false; error?: string; status?: number };
/** 抛错 = 请求没走到接口;返回 `ok:false` = 接口拒绝(可能没给原因)。 */
export type DepositSend = <T>(call: DepositCall, body?: object) => Promise<DepositReply<T>>;

/** 旧站的请求。取通道的错误码要看 HTTP 状态;「查到账」响应不是 JSON 时按断网算 —— 旧站一直如此。 */
export const depositFetch: DepositSend = async (call, body) => {
  const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = call === 'catalog' ? await fetch('/api/wallet/deposit', { cache: 'no-store' })
    : call === 'orders' ? await fetch('/api/wallet/deposits?limit=10', { cache: 'no-store' })
      : await fetch(call === 'rescan' ? '/api/wallet/deposit/rescan' : '/api/wallet/deposit', post);
  const json = call === 'rescan' ? await res.json() : await res.json().catch(() => null);
  return json?.ok && (call !== 'catalog' || res.ok) ? json : { ok: false, error: json?.error, status: res.status };
};

export type DepositMethod = 'CRYPTO' | 'FIAT';
export type RescanState = { busy: boolean; say: { tone: 'ok' | 'bad' | 'plain'; text: string } | null; network: string | null };
export type DepositState = {
  method: DepositMethod;
  networks: NetworkOpt[];
  channels: SgpayChannel[];
  minUsd: number | null;
  /** 通道取回来过一次(成功或失败)。没取回来时的空列表不是「没有通道」。 */
  catalogLoaded: boolean;
  /** 通道没取到:`status` 0 = 没连上。 */
  catalogFailure: { status: number; error?: string } | null;
  selNet: string | null;
  addr: CryptoAddr | null;
  addrLoading: boolean;
  /** 选中的币种。**只影响「核对」这一步,不影响地址** —— 同一条链上所有币共用同一个充值地址。 */
  selToken: string | null;
  gateway: string | null;
  amount: string;
  order: SgpayOrder | null;
  /** 失败原因;`about` = 哪一步的。 */
  msg: { text: string; about: 'address' | 'order' } | null;
  /** 在途单找过一次了(不管有没有)。 */
  resumed: boolean;
  /** 新版:玩家自己点过充值方式了。 */
  picked: boolean;
  rescan: RescanState;
  /** 下单 / 重试提交中。 */
  busy: boolean;
};

const INITIAL: DepositState = {
  method: 'CRYPTO', networks: [], channels: [], minUsd: null, catalogLoaded: false, catalogFailure: null,
  selNet: null, addr: null, addrLoading: false, selToken: null, gateway: null, amount: '100', order: null,
  msg: null, resumed: false, picked: false, rescan: { busy: false, say: null, network: null }, busy: false,
};

/** `onWallet`:余额可能变了(页面派发 `wallet:changed`)。 */
export function createDepositFlow(send: DepositSend, onChange: (s: DepositState) => void, onWallet: () => void) {
  const f = createForm<DepositState>(INITIAL, onChange);
  const scan = createForm<RescanState>(INITIAL.rescan, (rescan) => f.set({ rescan }));
  let life = 0;
  let addrRound = 0;
  let orderRound = 0;

  const orders = () => send<{ orders?: (SgpayOrder & { channel?: string })[] }>('orders').catch((): DepositReply<never> => ({ ok: false }));
  const issue = <T,>(body: object, offline: string) => send<T>('issue', body).catch((): DepositReply<never> => ({ ok: false, error: offline }));

  async function load(): Promise<void> {
    const mine = life;
    f.set({ catalogFailure: null });
    const r = await send<{ networks?: NetworkOpt[]; minUsd?: number | null; sgpayChannels?: SgpayChannel[] }>('catalog')
      .catch((): DepositReply<never> => ({ ok: false, status: 0 }));
    if (mine !== life) return;
    f.set(r.ok
      ? { catalogLoaded: true, networks: r.data.networks ?? [], minUsd: r.data.minUsd ?? null, channels: r.data.sgpayChannels ?? [] }
      : { catalogLoaded: true, catalogFailure: { status: r.status ?? 0, error: r.error } });
  }

  async function selectNetwork(network: string): Promise<void> {
    const mine = ++addrRound;
    f.set({ selNet: network, msg: null, addr: null, selToken: null, addrLoading: true });
    const r = await issue<CryptoAddr>({ network }, '网络没有连上，充值地址获取失败，请重试');
    if (mine !== addrRound) return; // 选中的已经不是这条链:地址、报错都不写
    if (!r.ok) { f.set({ addrLoading: false, msg: { text: r.error || '获取充值地址失败', about: 'address' } }); return; }
    // 默认选中**第一个**(= 这条链的出款代币,也是最常用的那个)。
    // 顺序由后端的链登记表决定,前端不再排一次序 —— 两处排序迟早不一致。
    f.set({ addrLoading: false, addr: r.data, selToken: r.data.tokens?.[0]?.symbol ?? null });
    onWallet();
  }

  /** 下单与重试同一条路:锁、写回、报错只有这一份。 */
  async function submit(body: object, say: { offline: string; refused: string }): Promise<boolean> {
    const at = orderRound;
    const done = await f.once({ msg: null }, () => issue<SgpayOrder>(body, say.offline), (r) => (at !== orderRound ? {}
      : r.ok ? { order: r.data } : { msg: { text: r.error || say.refused, about: 'order' } }));
    return done !== null && done.r.ok;
  }

  return {
    get: f.get,
    /** 离开页面:在途的读一律作废。 */
    clear() { life += 1; addrRound += 1; orderRound += 1; scan.reset(); f.reset(); },

    load,
    reload(): Promise<void> { f.set({ catalogLoaded: false }); return load(); },

    /**
     * **订单视图可重建**(PRD §3.7·6):刷新 / 付完跳回后页面状态丢了 —— 拉自己的订单列表,
     * 挑最近一张仍在「待支付(CREATED)」的 sgpay 单接着显示。跳回地址不带单号,所以按「最近的在途单」认。
     */
    async resume(): Promise<void> {
      const mine = life;
      const r = await orders();
      if (mine !== life) return;
      const pending = r.ok ? (r.data.orders ?? []).find((o) => o.channel === 'sgpay' && o.status === 'CREATED') : undefined;
      const s = f.get();
      // 新版里玩家已经自己点过方式:不替他切走;他手上已有单就不换。旧站照旧直接切到法币。
      const take = pending && !(s.picked && s.order) ? { order: pending, method: s.picked ? s.method : 'FIAT' as const } : {};
      f.set({ resumed: true, ...take });
    },

    /** 轮询一次:余额重取;待支付的单顺便刷新它自己的状态与支付信息。 */
    async poll(): Promise<void> {
      onWallet();
      const o = f.get().order;
      if (!o || o.status !== 'CREATED') return;
      const mine = life;
      const at = orderRound;
      const r = await orders();
      if (mine !== life || at !== orderRound || !r.ok) return;
      const fresh = (r.data.orders ?? []).find((x) => x.orderId === o.orderId);
      if (fresh) f.set({ order: fresh });
    },

    selectNetwork,
    setToken: (selToken: string) => f.set({ selToken }),
    setGateway: (gateway: string) => f.set({ gateway }),
    setAmount: (amount: string) => f.set({ amount }),

    async placeOrder(): Promise<void> {
      const { gateway, amount } = f.get();
      if (!gateway) { f.set({ msg: { text: '请先选择支付方式', about: 'order' } }); return; }
      // 服务端拒绝(通道未开 / 超限 / 无 IP / 牌价未配 / 在途 ≤3)的原因原样透出 —— 玩家要看得懂
      if (await submit({ gateway, amount }, { offline: '网络没有连上，订单没有创建成功，请确认后重试', refused: '创建充值订单失败' })) onWallet();
    },
    /** 「支付信息获取失败」态的重试:同 order_no 重新下单(不换号),只对超时态开放。 */
    async retryOrder(): Promise<void> {
      const id = f.get().order?.orderId;
      if (id) await submit({ retryOrderId: id }, { offline: '网络没有连上，支付信息仍未取回，请稍后再试', refused: '重试失败' });
    },

    /** 「我已转账,帮我查」:回溯扫描自己这个地址。结果原样转达接口给的那句话 ——
     *  四种结局(入账了/等确认/早就入过了/没查到)各有各的下一步,不许糊成「查询完成」。 */
    async rescan(): Promise<void> {
      const a = f.get().addr;
      if (!a) return;
      const done = await scan.once({ say: null, network: a.network },
        () => send<{ credited: number; message: string }>('rescan', { network: a.network, address: a.address })
          .catch((): DepositReply<never> => ({ ok: false, error: '查询失败,请稍后再试' })),
        (r) => ({ say: r.ok ? { tone: r.data.credited > 0 ? 'ok' : 'plain', text: r.data.message } : { tone: 'bad', text: r.error || '查询失败' } }));
      if (done?.r.ok && done.r.data.credited > 0) onWallet();
    },

    // ── 旧站:先选加密 / 法币,再在各自那一栏里选 ──
    pickMethod: (method: DepositMethod) => f.set({ method, msg: null, addr: null }),
    resetOrder: () => f.set({ order: null, msg: null }),

    // ── 新版:链与法币通道排在一起,点哪个就是哪个 ──
    pickNetwork(network: string): Promise<void> { f.set({ method: 'CRYPTO', picked: true }); return selectNetwork(network); },
    /** 切到法币通道:正在取的地址作废。手上有**待支付**的单 → 只切过去看它、不换通道,返回 false;已了结的单收起。 */
    pickChannel(code: string): boolean {
      const keep = f.get().order?.status === 'CREATED';
      addrRound += 1;
      if (!keep) orderRound += 1;
      f.set({ method: 'FIAT', picked: true, selNet: null, addr: null, selToken: null, addrLoading: false, msg: null, ...(keep ? {} : { order: null, gateway: code }) });
      return !keep;
    },
    /** 收起这张单、回到它那条通道的下单表单(通道已不在 → 当作还没选)。还没回来的轮询 / 重试不再把它带回来。 */
    closeOrder() {
      const { order, gateway, channels } = f.get();
      const back = channels.find((c) => c.code === (order?.gateway ?? gateway))?.code ?? null;
      orderRound += 1;
      f.set({ order: null, msg: null, gateway: back, picked: back !== null });
    },
  };
}
export type DepositFlow = ReturnType<typeof createDepositFlow>;
