'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { siteDate, siteDateTime, siteDateTimeSec, siteTzLabel } from '@/lib/siteTime';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';

// 后台时间显示的**时区注入**(ADR-42 批四,2026-08-12)。
//
// ⚠️ **这个文件不许 import antd,一行都不行。**
// `src/app/admin/layout.tsx` 是**服务端组件**,而它要 import `AdminTimeProvider`。
// 从 `components/admin`(barrel,拽着 antd)导入的话:typecheck 绿、`next build` 也绿,
// **部署完运营点开那一页才 500** —— 规范文件里 PageTitle 的教训,
// `test/clientBundleSafety.test.ts` 就是为这个形态存在的,而它在 2026-08-12 当场把我拦住了。
// 所以下面的 `cell()` 用裸 <span> 而不是 antd 的 <Text>。

const AdminTzContext = createContext<number>(DEFAULT_TZ_OFFSET_MIN);

export function AdminTimeProvider({ tzOffsetMin, children }: { tzOffsetMin: number; children: ReactNode }) {
  return <AdminTzContext.Provider value={tzOffsetMin}>{children}</AdminTzContext.Provider>;
}

const pad2 = (x: number) => String(x).padStart(2, '0');
function parse(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = typeof v === 'string' ? new Date(v) : v;
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 后台格式化时间的**唯一入口**(替代原来的 `fmtDate/fmtDateTime/fmtTime/timeCell`)。
 *
 * 那一族原来读 **Node 进程时区**,于是全后台 43 个页面显示的都是服务器时间,
 * 而概览页页头写着「按租户时区 UTC+X」—— 同一页上两个时刻不是一个钟。
 * 改成 hook 而不是「给每个函数加参数」:后者「忘了传」会静默回落到默认值,
 * 而默认值恰好与今天的真值相同,看不出来。
 */
export function useAdminTime() {
  const tz = useContext(AdminTzContext);
  return {
    tzOffsetMin: tz,
    tzLabel: siteTzLabel(tz),
    date: (v: string | Date | null | undefined, dash = '—') => { const d = parse(v); return d ? siteDate(d, tz) : dash; },
    dateTime: (v: string | Date | null | undefined, dash = '—') => { const d = parse(v); return d ? siteDateTime(d, tz) : dash; },
    time: (v: string | Date | null | undefined, dash = '—') => { const d = parse(v); return d ? siteDateTimeSec(d, tz).slice(11) : dash; },
    /** 表格单元格外壳(等宽小字)。**不用 antd 的 Text** —— 见文件头。 */
    cell: (v: string | Date | null | undefined): ReactNode => {
      const d = parse(v);
      if (!d) return <span style={{ opacity: 0.45 }}>—</span>;
      return (
        <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>
          {siteDateTime(d, tz)}
        </span>
      );
    },
  };
}

// 保留 `pad2` 的用途仅限本文件;别处要补零请各自写,不要从这里导出工具函数。
void pad2;
