'use client';

import { useCallback, useId } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { v2LoginHref } from '@/lib/v2/nextPath';
import type { V2ListState, V2LoadError } from '@/lib/v2/loader';
import { useV2Surfaces } from './V2Surfaces';

// 二级页的统一件(T01),放在 `V2Subpage` 里用,样式在 `subpage.css`。用法见 v2-subpage-pattern.md。

/** 白卡。 */
export function V2Card({ children }: { children: ReactNode }) {
  return <section className="v2s-card">{children}</section>;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'secondary'; busy?: boolean };
/** 主 / 次按钮。`busy` = 提交中:按钮禁用,连点不会重复提交。 */
export function V2Button({ tone = 'primary', busy = false, disabled, className, ...rest }: ButtonProps) {
  return <button type="button" {...rest} className={`v2s-btn ${tone}${className ? ` ${className}` : ''}`} disabled={disabled || busy} aria-busy={busy || undefined} />;
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & { label: string; hint?: ReactNode; error?: string | null };
/** 输入框(文字 / 密码都用它,密码传 `type="password"`)。`error` 有值时标红并读给读屏。 */
export function V2Field({ label, hint, error, type = 'text', ...input }: FieldProps) {
  const id = useId();
  const note = error || hint;
  return (
    <div className="v2s-field">
      <label htmlFor={id}>{label}</label>
      <input {...input} id={id} type={type} aria-invalid={error ? true : undefined} aria-describedby={note ? `${id}-note` : undefined} />
      {note ? <p id={`${id}-note`} className="v2s-field-note" data-tone={error ? 'bad' : undefined} role={error ? 'alert' : undefined}>{note}</p> : null}
    </div>
  );
}

/** 页内提示(一段说明)。操作结果的提示用外壳 `notice()`。 */
export function V2Tip({ children }: { children: ReactNode }) {
  return <p className="v2s-tip">{children}</p>;
}

/** 筛选条:一排胶囊,手机放不下时横滑。 */
export function V2Filters<K extends string>({ label, items, value, onChange }: {
  label: string; items: ReadonlyArray<{ v: K; l: string }>; value: K; onChange: (v: K) => void;
}) {
  return (
    <div className="v2s-filters" role="group" aria-label={label}>
      {items.map((x) => (
        <button key={x.v} type="button" aria-pressed={x.v === value} onClick={() => onChange(x.v)}>{x.l}</button>
      ))}
    </div>
  );
}

/** 加载中。 */
export function V2Loading() {
  return <div className="v2s-loading" role="status" aria-label="加载中"><i /><i /><i /></div>;
}

/** 空态:一句标题 + 一句说明 + 可选按钮。 */
export function V2Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <div className="v2s-state"><b>{title}</b><p>{text}</p>{children}</div>;
}

/** 失败态:原样显示接口那句话 + 重试;登录过期(401)给「去登录」,登录后回到这一页。 */
export function V2Failed({ error, onRetry }: { error: V2LoadError | null; onRetry: () => void }) {
  const router = useRouter();
  const here = usePathname();
  const expired = error?.status === 401;
  return (
    <div className="v2s-state" role="alert">
      <b>{expired ? '登录已过期' : '没能加载出来'}</b>
      <p>{expired ? '重新登录后可以继续查看。' : error?.message}</p>
      {expired
        ? <V2Button onClick={() => router.push(v2LoginHref(here))}>去登录</V2Button>
        : <V2Button onClick={onRetry}>重试</V2Button>}
    </div>
  );
}

/** 列表底部:加载更多 / 加载中 / 失败重试 / 到底了。 */
export function V2ListFoot({ list, onMore }: { list: Pick<V2ListState<unknown>, 'more' | 'hasMore' | 'error' | 'total'>; onMore: () => void }) {
  if (!list.hasMore) return <p className="v2s-foot">已经到底了{list.total === null ? '' : ` · 共 ${list.total} 条`}</p>;
  return (
    <div className="v2s-foot">
      {list.more === 'failed' ? <p role="alert">{list.error?.message}</p> : null}
      <V2Button tone="secondary" busy={list.more === 'loading'} onClick={onMore}>
        {list.more === 'loading' ? '加载中…' : list.more === 'failed' ? '重试' : '加载更多'}
      </V2Button>
    </div>
  );
}

/** 确认弹层:取消 / 确认。点确认先关弹层再执行,所以同一次确认只会执行一次。 */
export function useV2Confirm() {
  const { openPanel, closePanel } = useV2Surfaces();
  return useCallback((o: { title: string; body: ReactNode; confirmText: string; onConfirm: () => void }) => {
    openPanel({
      title: o.title,
      body: typeof o.body === 'string' ? <p>{o.body}</p> : o.body,
      actions: (
        <>
          <button type="button" className="secondary" data-action="panel-close">取消</button>
          <button type="button" className="primary" onClick={() => { closePanel(); o.onConfirm(); }}>{o.confirmText}</button>
        </>
      ),
    });
  }, [openPanel, closePanel]);
}
