'use client';
import { useState } from 'react';
import { CopyOutlined, CheckCircleOutlined } from './icons';
import { copyText } from './clipboard';

// Copy-to-clipboard with transient "已复制" feedback.
// 复制失败要说出来(「请手动复制」)—— 原来失败时什么都不显示,演示环境(http)上表现为「点了没反应」。
export function CopyButton({ value, label = '复制', className = '' }: { value: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(value);
        setState(ok ? 'copied' : 'failed');
        setTimeout(() => setState('idle'), ok ? 1500 : 2500);
      }}
      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${className}`}
      style={{
        background: 'var(--au-chip)',
        color: state === 'copied' ? 'var(--au-up)' : state === 'failed' ? 'var(--au-down)' : 'var(--au-sub)',
      }}
    >
      {state === 'copied' ? <CheckCircleOutlined /> : <CopyOutlined />}
      {state === 'copied' ? '已复制' : state === 'failed' ? '请手动复制' : label}
    </button>
  );
}
