// 提现的**流程**(v2-features T08):取余额 → 取规则与网络 → 提交 → 刷新余额。纯逻辑,不引 React、不带外观。
// 旧站 `WithdrawForm.tsx`(页面、充值页右栏、游戏内弹窗)与新版 `/v2/withdraw` 共用;React 壳是 `useWithdraw.ts`,显示口径与话在 `withdrawView.ts`。
//
// 承重的四条(都关系到玩家的钱):
// · **幂等钥匙**(`key`):挂载后才备(首渲染取随机值会水合失败);没备好不发请求;拒绝、断网都不换,**只有提交成功之后才换新的**。
//   2026-08-30 之前每次提交现生成一把,服务端那道唯一约束从来没触发过:超时重发、点两下都是两笔真实提现。
// · **提交锁**(`submitForm.ts` 的 `once`):同一刻连点只发一次,**不自动重试**;成功后一直锁到余额取回来。
// · **成功说的是服务端那张单**(`done`):金额、手续费、到账、地址全取自响应,不取玩家框里的字。
// · 金额、限额、白名单、冷静期、支付密码全由服务端判,这里只转述。手续费预估走 `computeWithdrawalFee`(见 `withdrawView.ts`)。

import { randomId } from '@/components/ui/randomId';
import type { NetworkOpt } from './fields';
import { createForm } from './submitForm';

/** 租户配的提现规则(由 `GET /api/wallet/withdraw` 下发)。0 一律表示「不限 / 无」。 */
export interface WithdrawRules {
  feePercent: number; feeFixedUsd: number;
  minUsd: number; maxUsd: number;
  dailyMaxUsd: number; dailyMaxCount: number;
  requirePaymentPassword: boolean;
}

/** 提交成功时服务端返回的那张单。 */
export interface WithdrawOrder {
  transactionId: string; status: string; network: string; toAddress: string;
  usd: string; fee: string; net: string; payoutCurrency: string; payoutAmount: string;
}

type Catalog = { networks?: NetworkOpt[]; whitelistOnly?: boolean; rules?: WithdrawRules | null; hasPaymentPassword?: boolean; addressCooldownHours?: unknown };

/** 三个请求:余额 · 规则与网络 · 提交。 */
export type WithdrawCall = 'balance' | 'catalog' | 'submit';
export type WithdrawReply<T> = { ok: true; data: T } | { ok: false; error?: string; status?: number };
/** 抛错 = 没拿到接口的答复(提交时:**钱可能已经冻结**);返回 `ok:false` = 接口明确拒绝。 */
export type WithdrawSend = <T>(call: WithdrawCall, body?: object) => Promise<WithdrawReply<T>>;

/** 旧站的请求。响应不是 JSON 按没拿到答复抛出(428 除外)—— 旧站一直如此。 */
export const withdrawFetch: WithdrawSend = async (call, body) => {
  const res = call === 'submit'
    ? await fetch('/api/wallet/withdraw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    : await fetch(call === 'balance' ? '/api/wallet' : '/api/wallet/withdraw', { cache: 'no-store' });
  const json = res.status === 428 ? await res.json().catch(() => null) : await res.json();
  return json?.ok ? json : { ok: false, error: json?.error, status: res.status };
};

/** 服务端撞上同一把钥匙时的那句(`lib/withdrawals.ts`)。它**不带回原来那张单**,所以页面只能转述 + 请玩家看记录。 */
export const isDuplicateReply = (error: string | undefined): boolean => /请勿重复提交/.test(error ?? '');

export type WithdrawState = {
  /** 可提现余额(展示串)。`balanceLoaded` 之前是占位 0。 */
  balance: string;
  balanceLoaded: boolean;
  amount: string;
  networks: NetworkOpt[];
  /** 「还没查回来」和「查回来是空的」必须分开 —— 合成一个的话,加载的头一瞬会闪一下「暂未开放提现」。 */
  loaded: boolean;
  /** 规则没取到:`status` 0 = 没连上。 */
  failure: { status: number; error?: string } | null;
  network: string | null;
  address: string;
  /** 租户规则。**在玩家按下按钮之前就要看得到**:提交即冻结余额。 */
  rules: WithdrawRules | null;
  hasPin: boolean;
  /** 本站只许提到已绑定的地址。`null` = 没读到。 */
  whitelistOnly: boolean | null;
  /** 新收款地址冷静期小时数。`0` = 租户关了,`null` = 没读到,两者要分开。 */
  cooldownHours: number | null;
  /** 幂等钥匙。空串 = 还没备好。 */
  key: string;
  pin: string;
  /** 服务端说过要支付密码。 */
  needPin: boolean;
  /** 失败原因(接口原话)。 */
  msg: string | null;
  done: WithdrawOrder | null;
  /** 有一次提交没拿到答复,至今没弄清成没成。直到成功、或接口明说「重复提交」才消。 */
  unsure: boolean;
  /** 接口说这把钥匙已经建过单。 */
  duplicate: boolean;
  busy: boolean;
};

const INITIAL: WithdrawState = {
  balance: '0', balanceLoaded: false, amount: '', networks: [], loaded: false, failure: null, network: null, address: '',
  rules: null, hasPin: false, whitelistOnly: null, cooldownHours: null, key: '', pin: '', needPin: false,
  msg: null, done: null, unsure: false, duplicate: false, busy: false,
};

export type WithdrawOutcome = 'done' | 'refused' | 'lost';

/** `onWallet`:余额变了(页面派发 `wallet:changed`)。 */
export function createWithdrawFlow(send: WithdrawSend, onChange: (s: WithdrawState) => void, onWallet: () => void) {
  const f = createForm<WithdrawState>(INITIAL, onChange);
  let life = 0;
  let asked = 0;
  let shown = 0;

  async function refreshBalance(): Promise<void> {
    const mine = life;
    const turn = ++asked;
    const r = await send<{ display: string }>('balance').catch(() => null);
    // 先问的晚回来,不许盖掉后问的:那是变动之前的旧数。
    if (!r?.ok || mine !== life || turn < shown) return;
    shown = turn;
    f.set({ balance: r.data.display, balanceLoaded: true });
  }

  async function loadRules(): Promise<void> {
    const mine = life;
    f.set({ failure: null });
    const r = await send<Catalog>('catalog').catch((): WithdrawReply<never> => ({ ok: false, status: 0 }));
    if (mine !== life) return;
    if (!r.ok) { f.set({ failure: { status: r.status ?? 0, error: r.error } }); return; }
    const networks = r.data.networks ?? [];
    f.set({
      loaded: true, networks, network: f.get().network ?? networks[0]?.network ?? null,
      whitelistOnly: !!r.data.whitelistOnly, rules: r.data.rules ?? null, hasPin: !!r.data.hasPaymentPassword,
      // `0` 是「关闭」的合法值 —— 用 `typeof … === 'number'`,别用真假值判。
      cooldownHours: typeof r.data.addressCooldownHours === 'number' ? r.data.addressCooldownHours : null,
    });
  }

  function settle(r: WithdrawReply<WithdrawOrder>): Partial<WithdrawState> {
    // 这一单成了,下一单才换新钥匙 —— 提前换会让「重发」变成第二笔真实提现。
    if (r.ok) return { done: r.data, key: randomId(), pin: '', needPin: false, unsure: false, duplicate: false };
    const { unsure, needPin } = f.get();
    const duplicate = isDuplicateReply(r.error);
    const pinAsked = r.status === 428 || (r.error ?? '').includes('支付密码');
    return {
      msg: r.error || (r.status === 428 ? '请输入支付密码以授权提现' : '提现失败'),
      needPin: needPin || pinAsked,
      duplicate,
      // 5xx 说不清单子建没建成,按没拿到答复算。
      unsure: !duplicate && (unsure || (r.status ?? 0) >= 500),
    };
  }

  return {
    get: f.get,
    /** 离开页面:支付密码只在内存里,一起清空;晚到的响应不再写回。 */
    clear() { life += 1; f.reset(); },
    /** 备好幂等钥匙。只能在挂载之后调。 */
    arm() { if (!f.get().key) f.set({ key: randomId() }); },
    load: () => Promise.all([refreshBalance(), loadRules()]),
    loadRules,
    refreshBalance,
    setAmount: (amount: string) => f.set({ amount }),
    setNetwork: (network: string) => f.set({ network }),
    setAddress: (address: string) => f.set({ address }),
    setPin: (pin: string) => f.set({ pin }),
    /** 看完成功结果,再提一笔:金额清空(留着的话误点一下就是第二笔),网络与地址留着。 */
    again: () => f.set({ done: null, amount: '' }),
    /** 提交一次。上一次没回来、或钥匙没备好 → null,什么都不发。 */
    async submit(): Promise<WithdrawOutcome | null> {
      const s = f.get();
      if (!s.key) return null;
      const mine = life;
      const body = {
        amount: s.amount, idempotencyKey: s.key, network: s.network, toAddress: s.address.trim(),
        ...(s.pin ? { paymentPassword: s.pin } : {}),
      };
      const sent = await f.once({ msg: null, done: null }, async (): Promise<WithdrawOutcome> => {
        const r = await send<WithdrawOrder>('submit', body).catch(() => null);
        const live = mine === life;
        if (!r) { if (live) f.set({ unsure: true, duplicate: false }); return 'lost'; }
        if (live) f.set(settle(r));
        if (!r.ok) return 'refused';
        await refreshBalance(); // 按钮锁到这里:余额还是旧数时别让人接着点
        onWallet();
        return 'done';
      }, () => ({}));
      return sent && sent.r;
    },
  };
}
export type WithdrawFlow = ReturnType<typeof createWithdrawFlow>;
