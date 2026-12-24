'use client';
import { useEffect } from 'react';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import type { SavedAddr } from './fields';

// 收款地址簿的**唯一数据出入口**:旧站「收款地址」页、旧提现表单里的地址选择器、新版 `/v2/addresses` 都用它 ——
// 加 / 删 / 列的调用只有一处,不会出现"页面上删了、弹窗里还在"。
// 两套外观只有请求函数不同(`AddressSend`):旧站 `addressFetch`,新版走 `lib/v2/api.ts`(`v2/pages/addresses/addressSend.ts`)。
// 添加 / 删除那两张表单的流程(提交锁、什么时候清支付密码)在 `addressBookFlow.ts`。

export type AddressReply<T> = { ok: true; data: T } | { ok: false; error?: string; status?: number };
/** 抛错 = 请求没走到接口;返回 `ok:false` = 有一句话可以给玩家看。 */
export type AddressSend = <T>(method: 'GET' | 'POST' | 'DELETE', body?: object) => Promise<AddressReply<T>>;

/** 旧站的请求。响应不是 JSON:删除按失败返回(「删除失败」),其余按断网抛出 —— 旧站一直如此。 */
export const addressFetch: AddressSend = async (method, body) => {
  const res = await fetch('/api/wallet/addresses', method === 'GET' ? { cache: 'no-store' } : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = method === 'DELETE' ? await res.json().catch(() => null) : await res.json();
  return json?.ok ? json : { ok: false, error: json?.error, status: res.status };
};

export type NewAddress = { family: string; address: string; label?: string; paymentPassword?: string };
export type AddressBookState = {
  addresses: SavedAddr[];
  loading: boolean;
  /** 至少取到过一次。没取到过时的空列表不是「没有地址」。 */
  loaded: boolean;
  /** 刷新失败时保留上一批,但必须给玩家信号;否则旧列表会伪装成"刚刷新成功"。 */
  reloadError: string | null;
  /** 同一次失败的接口原话与状态码(新版第一次就取不到时用)。 */
  failure: { status: number; error?: string } | null;
};

export function createAddressBook(send: AddressSend, onChange: (s: AddressBookState) => void) {
  const initial: AddressBookState = { addresses: [], loading: false, loaded: false, reloadError: null, failure: null };
  let state = initial;
  let round = 0;
  const set = (patch: Partial<AddressBookState>) => { state = { ...state, ...patch }; onChange(state); };

  async function reload(): Promise<void> {
    const mine = ++round;
    set({ loading: true });
    const r = await send<{ addresses?: SavedAddr[] }>('GET').catch((): AddressReply<never> => ({ ok: false }));
    if (mine !== round) return;
    set(r.ok
      ? { loading: false, loaded: true, addresses: r.data.addresses ?? [], reloadError: null, failure: null }
      : { loading: false, reloadError: '收款地址暂时无法刷新，已保留上次看到的内容。', failure: { status: r.status ?? 0, error: r.error } });
  }

  return {
    get: () => state,
    reload,
    /** 返回新增地址(成功,服务端规范化后的)或错误文案(失败)—— 调用方决定怎么展示。 */
    async add(input: NewAddress): Promise<{ ok: true; address: string } | { ok: false; error: string; status?: number }> {
      try {
        const r = await send<{ address?: { address?: string } }>('POST', input);
        if (!r.ok) return { ok: false, error: r.error || '添加失败', status: r.status };
        await reload();
        return { ok: true, address: r.data.address?.address ?? input.address };
      } catch {
        return { ok: false, error: '网络异常，请检查网络后重试' };
      }
    },
    /** **失败原因要交回去**(2026-08-30):吞掉的话,表现是「点了删除,什么都没发生,也没有任何提示」。 */
    async remove(id: string, paymentPassword?: string): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
      try {
        const r = await send('DELETE', { id, ...(paymentPassword ? { paymentPassword } : {}) });
        if (!r.ok) return { ok: false, error: r.error || '删除失败', status: r.status };
        await reload();
        return { ok: true };
      } catch {
        return { ok: false, error: '网络异常,请重试' };
      }
    },
    clear() { round += 1; state = initial; onChange(state); },
  };
}
export type AddressBook = ReturnType<typeof createAddressBook>;

/** `send` 只在第一次渲染时读。`book` 是同一份、不随渲染变的对象,给 `addressBookFlow.ts` 的两张表单用。 */
export function useAddressBook(send: AddressSend = addressFetch) {
  const [state, book] = useSecurityFlow((on) => createAddressBook(send, on));
  useEffect(() => { void book.reload(); }, [book]);
  return { ...state, reload: book.reload, add: book.add, remove: book.remove, book };
}
