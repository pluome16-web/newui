'use client';
import { Component, type ReactNode } from 'react';
import { Alert } from 'antd';

interface Props { children: ReactNode; label: string; /** 多久之后自动重试一次(毫秒),默认 30 秒。 */ retryMs?: number }
interface State { error: Error | null }

const DEFAULT_RETRY_MS = 30_000;

/**
 * 单块渲染错误边界:某一块抛错时只让那一块显示「这一块加载失败」,不带走整页。
 *
 * 背景(T2 · 对账页白屏单修,2026-09):对账页此前没有任何错误边界 —— 漂移明细三列
 * 口径分叉(接口发美元小数串、按分解析的 `fmtUsd` 去渲染)在有账本漂移的租户身上
 * 直接把 `SyntaxError` 甩出渲染树,`Card`/`Table` 都接不住,结果是**整页白屏**,
 * 而那恰好是运营最需要打开这页的那一刻。
 *
 * React 错误边界只能用 class 组件实现(`getDerivedStateFromError` 没有 hooks 等价物),
 * 这是本文件是 class 而不是 function 组件的唯一原因;仓库其余组件维持函数组件写法。
 * 不引新库 —— antd 没有现成的错误边界组件,这里只是最小实现 + 复用 `Alert`。
 *
 * ── 自己会复位(T17,D-433 T2 遗留)────────────────────────────────────────
 * 接住错误后没有任何东西会让这一块恢复,运营只能手动刷新整页。这里改成定时器
 * 自动复位:子树重新挂载会重新触发它自己的取数(各页面 `useEffect` 里的 `load()`),
 * 这一轮成功就自愈;仍然失败会再次抛错、再次进这里,定时器重新排,不会卡死。
 * 没有采用「外部 resetKey」的写法 —— 那需要调用方在自己的取数成功时手动传一个变化的
 * 值进来,而这个边界此前两处用法(整块「资金对账与监控」、内层「账本漂移明细」)
 * 一处包着会独立轮询的整块面板、一处包着深埋在别的组件渲染树里的一张表,
 * 统一交给边界自己定时重试,调用方一行都不用改,两处用法同时受益。
 */
export class AdminBlockErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  private timer: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack: string }) {
    // 这里留 console.error 是因为错误边界本身就是"接住渲染异常"的最后一道:
    // 渲染错误不会像接口错误那样有响应体或审计记录可查,不在这里打印的话,
    // 这块为什么挂掉只有猜。
    // eslint-disable-next-line no-console
    console.error(`[AdminBlockErrorBoundary:${this.props.label}]`, error, info.componentStack);
    this.scheduleReset();
  }

  componentWillUnmount() {
    if (this.timer) clearTimeout(this.timer);
  }

  private scheduleReset() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.setState({ error: null });
    }, this.props.retryMs ?? DEFAULT_RETRY_MS);
  }

  render() {
    if (this.state.error) {
      return (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={`「${this.props.label}」这一块加载失败`}
          description={this.state.error.message || '未知错误'}
        />
      );
    }
    return this.props.children;
  }
}
