// 收款地址「添加」「删除」两张表单的**流程**(v2-features T06):纯逻辑,不引 React、不带外观。
// 旧站 `AddressBookManager.tsx`(手机、电脑两份版面)与新版 `/v2/addresses` 共用;React 壳是 `account/useSecurityFlow.ts`。
//
// 承重的三条(加、删都是动玩家的提现能力):
// · **提交锁**(`once` 里的 `locked`):上一次没回来之前再点直接丢掉。按钮的 disabled 要等 React 渲染完才生效,
//   同一刻连点两下挡不住。**不自动重试**。
// · **关掉即清空**(`clear`):支付密码只在内存里;晚到的响应也不再写回。
// · **冷静期不在这里算**:页面只显示服务端给的整句 `coolingLabel`。

import type { AddressBook } from './addressBook';
import { classifyAddressSubmitIssue, visibleAddressFamily, type AddressFamilyKey, type AddressIssue } from './addressBookPresentation';

function createForm<S extends { busy: boolean }>(initial: S, onChange: (s: S) => void) {
  let state = initial;
  let round = 0;
  let locked = false;
  const set = (patch: Partial<S>) => { state = { ...state, ...patch }; onChange(state); };
  /** 换成一张新表单。上一次提交还没回来的话按钮仍锁着,回来才解。 */
  const reset = (patch: Partial<S> = {}) => { round += 1; state = { ...initial, ...patch, busy: locked }; onChange(state); };
  return {
    get: () => state,
    set,
    reset,
    /** 提交一次;上一次没回来 → null。`live` = 回来时表单还开着(只有这时才写 `settle` 给的状态)。 */
    async once<R>(start: Partial<S>, work: () => Promise<R>, settle: (r: R) => Partial<S>): Promise<{ r: R; live: boolean } | null> {
      if (locked) return null;
      locked = true;
      const mine = round;
      set({ ...start, busy: true } as Partial<S>);
      try {
        const r = await work();
        if (mine === round) set(settle(r));
        return { r, live: mine === round };
      } finally {
        locked = false;
        set({ busy: false } as Partial<S>);
      }
    },
  };
}

// ── 添加 ────────────────────────────────────────────────────────────────

export type AddressFormState = {
  family: AddressFamilyKey;
  address: string;
  label: string;
  pin: string;
  issue: AddressIssue | null;
  /** 重复时,地址簿里已有的那一条。 */
  highlightId: string | null;
  /** 刚加成功的地址。**只存地址**:它现在冷不冷静从刷新后的列表里现查。 */
  addedAddress: string | null;
  busy: boolean;
};

export function createAddressForm(book: Pick<AddressBook, 'get' | 'add'>, onChange: (s: AddressFormState) => void) {
  const f = createForm<AddressFormState>({ family: 'EVM', address: '', label: '', pin: '', issue: null, highlightId: null, addedAddress: null, busy: false }, onChange);
  return {
    get: f.get,
    clear: () => f.reset(),
    setFamily: (family: AddressFamilyKey) => f.set({ family, issue: null }),
    setAddress: (address: string) => f.set({ address, issue: null, highlightId: null }),
    setLabel: (label: string) => f.set({ label }),
    setPin(pin: string) {
      const kind = f.get().issue?.kind;
      f.set({ pin, ...(kind === 'wrongPin' || kind === 'missingPin' || kind === 'rateLimited' ? { issue: null } : {}) });
    },
    /** 办成 → `added`(服务端规范化后的地址);重复 → `duplicateId`(给页面滚过去);其余 null,话在 `issue` 里。 */
    async submit(): Promise<{ added: string } | { duplicateId: string } | null> {
      const s = f.get();
      if (wrongFamilyOf(s)) return null;
      const address = s.address.trim();
      const done = await f.once(
        { addedAddress: null, issue: null },
        () => book.add({ family: s.family, address, label: s.label.trim() || undefined, paymentPassword: s.pin || undefined }),
        (r) => {
          if (r.ok) return { address: '', label: '', pin: '', addedAddress: r.address, issue: null };
          const kind = classifyAddressSubmitIssue(r.status, r.error);
          const existing = kind === 'duplicateAddress'
            ? book.get().addresses.find((a) => a.family === s.family && a.address.toLowerCase() === address.toLowerCase()) : null;
          return { issue: { kind, text: r.error }, ...(kind === 'wrongPin' ? { pin: '' } : {}), ...(existing ? { highlightId: existing.id } : {}) };
        },
      );
      if (!done) return null;
      if (done.r.ok) return { added: done.r.address };
      const { issue, highlightId } = f.get();
      return done.live && issue?.kind === 'duplicateAddress' && highlightId ? { duplicateId: highlightId } : null;
    },
  };
}

/** 填的地址明显属于另一条链 → 那条链;否则 null。 */
export function wrongFamilyOf(s: Pick<AddressFormState, 'family' | 'address'>): AddressFamilyKey | null {
  const detected = visibleAddressFamily(s.address);
  return detected && detected !== s.family ? detected : null;
}

/** 「保存地址」能不能点、写什么。三份版面共用这一份判定。 */
export function addressSaveState(s: AddressFormState, need: { requirePaymentPassword: boolean; paymentPasswordSet: boolean }) {
  const wrongFamily = wrongFamilyOf(s);
  /** 本站要求支付密码而玩家还没设:先去设,这里不能加。 */
  const needSetup = need.requirePaymentPassword && !need.paymentPasswordSet;
  return {
    wrongFamily,
    needSetup,
    saveDisabled: s.busy || !s.address.trim() || !!wrongFamily || s.issue?.kind === 'rateLimited' || needSetup,
    saveLabel: s.busy ? '添加中…' : wrongFamily ? '请先切换到正确链' : '保存地址',
  };
}

// ── 删除 ────────────────────────────────────────────────────────────────

/** 正在确认删除哪一条(null = 没开)、填的支付密码、失败原因。 */
export type AddressRemovalState = { id: string | null; pin: string; msg: string | null; busy: boolean };

/** `id`:一次只为一条地址开的弹层(新版)直接给;同一份流程反复用的(旧站)用 `open`。`clear` = 关弹层。 */
export function createAddressRemoval(book: Pick<AddressBook, 'remove'>, onChange: (s: AddressRemovalState) => void, id: string | null = null) {
  const f = createForm<AddressRemovalState>({ id, pin: '', msg: null, busy: false }, onChange);
  return {
    get: f.get,
    clear: () => f.reset(),
    open: (next: string) => f.reset({ id: next }),
    setPin: (pin: string) => f.set({ pin }),
    /** `live` = 回来时弹层还开着(没被玩家先关掉)。没删成 → `ok:false`,话在 `msg` 里。 */
    async confirm(): Promise<{ ok: boolean; live: boolean } | null> {
      const s = f.get();
      if (!s.id) return null;
      const target = s.id;
      const done = await f.once(
        { msg: null },
        () => book.remove(target, s.pin || undefined),
        (r) => (r.ok ? { id: null, pin: '' } : { msg: r.error, ...(r.status === 401 ? { pin: '' } : {}) }),
      );
      return done && { ok: done.r.ok, live: done.live };
    },
  };
}
