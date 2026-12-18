'use client';

// 充值/提现表单的小基元。抽出来是为了让**弹窗版与页面版共用同一份表单** ——
// 两个入口各维护一半,是这个项目反复吃过的亏。

export function Label({ children }: { children: React.ReactNode }) {
  return <span className="pc-wf-al mb-1.5 block text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{children}</span>;
}

export function Segmented({ value, onChange, options }: {
  value: string; onChange: (v: string) => void; options: { value: string; label: React.ReactNode }[];
}) {
  return (
    <div className="inline-flex w-full rounded-pill p-1" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button key={o.value} type="button" onClick={() => onChange(o.value)} data-on={active}
            className="flex-1 rounded-pill py-2 text-sm font-semibold transition-colors"
            style={active ? { background: 'var(--au-navon)', color: 'var(--au-ink)' } : { color: 'var(--au-sub)' }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function ChipRow({ items, value, onChange }: { items: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((c) => <button key={c} type="button" onClick={() => onChange(c)} className="au-seg" data-outline="true" data-active={value === c}>{c}</button>)}
    </div>
  );
}

export interface NetworkOpt { network: string; label: string; token: string; confirmations: number; isTestnet: boolean; family?: string }
export interface SavedAddr {
  id: string; family: string; address: string; label: string | null; createdAt: string;
  /** 仍在新地址冷静期内(2026-09-20 T53)。服务端算好,玩家端不自己算。 */
  cooling?: boolean;
  /** 「冷静期中,将于 X 可用」—— 服务端按租户时区格式化好的整句,不是时间戳。 */
  coolingLabel?: string | null;
}

/** 链族:Tron 系一族,其余 EVM 一族(一个 EVM 地址在所有 EVM 链通用)。 */
export function famOf(network: string | null): string {
  return network === 'TRON' || network === 'NILE' ? 'TRON' : 'EVM';
}

/**
 * 电脑端网络卡片的两行字(原型 `.net`:粗体一行 + 灰色小字一行,如「TRC20 / Tron」「Arbitrum / One」)。
 * **只拆现有的 `label`,不新造名字**:`Tron (TRC20)` → 括号里的做粗体、前面的做小字;
 * 没有括号的(`Arbitrum One`)按第一个空格拆。测试网的「(测试网)」摘掉,由调用方另画「测试」小标。
 */
export function pcNetParts(label: string): { main: string; sub: string } {
  const bare = label.replace(/\s*\(测试网\)\s*/g, ' ').trim();
  const m = bare.match(/^(.*?)\s*\(([^)]+)\)$/);
  if (m) return { main: m[2], sub: m[1] };
  const i = bare.indexOf(' ');
  return i > 0 ? { main: bare.slice(0, i), sub: bare.slice(i + 1) } : { main: bare, sub: '' };
}
