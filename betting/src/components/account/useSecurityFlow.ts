'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * `lib/accountSecurityFlow.ts` 里那些流程的 React 壳:组件挂着就有一份状态,**卸载(弹层关掉)即清空**。
 * `make` 只在第一次渲染时调一次,别把会变的东西闭包进去 —— 回调在调用时传(如 `flow.save(onDone)`)。
 */
export function useSecurityFlow<F extends { get: () => unknown; clear: () => void }>(make: (onChange: (s: unknown) => void) => F): [ReturnType<F['get']>, F] {
  const [held, setHeld] = useState<unknown>(null);
  const ref = useRef<F | null>(null);
  if (ref.current === null) ref.current = make(setHeld);
  const flow = ref.current;
  useEffect(() => () => flow.clear(), [flow]);
  return [(held ?? flow.get()) as ReturnType<F['get']>, flow];
}
