// 「提交一次」的共用件(v2-features T06 写,T07 搬出来):收款地址的加 / 删、充值下单 / 重试 / 查到账都用它。纯逻辑,不引 React。
//
// · **提交锁**(`once` 里的 `locked`):上一次没回来之前再点直接丢掉。按钮的 disabled 要等 React 渲染完才生效,
//   同一刻连点两下挡不住。**不自动重试**。
// · **换新表单**(`reset`):还没回来的那次提交,回来后不再写回。

export function createForm<S extends { busy: boolean }>(initial: S, onChange: (s: S) => void) {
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
