'use client';
import { useEffect, useLayoutEffect } from 'react';

/**
 * `useLayoutEffect` 的同构别名:浏览器用 layout effect,服务端退回 `useEffect`。
 *
 * ── 为什么需要它(2026-09-09)────────────────────────────────────────────────
 * 后台的配置类页面是同一个形状:`<Card loading>` 在加载期渲染骨架屏,数据回来后
 * 才渲染 `<Form form={form}>`,而回填走 `form.setFieldsValue(...)`。
 * 回填**写在取数那一步里**会在控制台留一条
 * 「Instance created by `useForm` is not connected to any Form element」——
 * 那一刻 `<Form>` 还没挂,而 rc-field-form 在表单方法被调用后用一个 `setTimeout`
 * 检查「挂上没有」。这是一场竞速:React 的重渲染排在调度器队列上、检查排在 `setTimeout(0)` 上,
 * 谁先到不确定,所以那条报错**时有时无**(机器越忙越容易出现)。
 *
 * 把回填挪进 effect 就没有竞速了 —— 但**必须是 layout effect**:
 * 普通 `useEffect` 在**绘制之后**才跑,会闪一帧空输入框。
 * 那一帧不是无害的:`LimitsForm` 里早就写着,空输入框在那些页面上的含义是
 * 「留空 = 用平台默认」,闪的那一下说的是反话。layout effect 在绘制**之前**同步跑完。
 *
 * 服务端不跑 layout effect(React 会为此警告),所以按环境退回 `useEffect` ——
 * 与 `vendor/pro-layout-breakpoint/useMediaQuery.js` 里的写法同一个形状。
 */
export const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
