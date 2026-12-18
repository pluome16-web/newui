import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { adminReports } from '@/lib/adminReports';
import { unitValue } from '@/lib/risk';
import { getGameDef } from '@/games/registry';
import { jsonOk, handleError } from '@/lib/api';
import { reportTzOf, widestTenantTzOffsetMin } from '@/lib/reportTz';
import { tzWindowStartUtc } from '@/lib/reportWindow';
import { tenantDayKey } from '@/lib/cashbackPeriods';

// Daily aggregated report. Amounts are normalized to "units" (≈ USDT-equiv)
// so multiple currencies can be summed on one axis.
//
// ── 归日:租户时区(2026-08-12,ADR-42 批一)────────────────────────────────
// 这里原来有**自己的一套日期分桶**(本地 `getFullYear/getMonth/getDate` + `setHours`),
// 与 `src/lib/tenantReports.ts` 那套完全平行。原注释写的是
// 「用 LOCAL date components 让播种与归日一致」—— 当初正是为了修另一个错位而**故意**
// 用本地时区的:播种与归日都用同一把错的尺子,所以自洽,但与返水/概览/返现全对不上。
//
// **只改 lib 层的话,报表页图表还是旧口径** —— 这是「同一个功能有第二份日界代码」的
// 标准形态(本轮第三次撞到)。现在两边共用 `tenantDayKey`,一把尺子到底。
//
// ⚠️ **平台视角的口径妥协(明写,不是遗漏)**:这条路由既服务单租户也服务平台跨租户。
// 单租户时用它自己的时区;平台跨租户时用**最东**那个租户的时区当统一尺子 ——
// 因为这里的行没带 tenantId,无法逐行按各自时区归日。
// 真要逐租户精确,得改成 SQL 聚合(像 `platformReports` 那样 join Tenant),
// 那是另一件事;这里先把「与租户自己看到的一天对齐」这一层做对。

export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('reports.view');
    // 读侧在 `@/lib/adminReports`(2026-08-27 搬出去,两侧页面要服务端直出首屏)。
    const rangeDays = Number(new URL(req.url).searchParams.get('range')) || 30;
    return jsonOk(await adminReports({ tenantFilter, rangeDays }));
  } catch (e) {
    return handleError(e);
  }
}
