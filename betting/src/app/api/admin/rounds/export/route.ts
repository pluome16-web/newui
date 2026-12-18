import { adminScope } from '@/lib/adminScope';
import { listAdminRounds } from '@/lib/adminRoundList';
import { parseRoundsQuery } from '@/lib/adminRoundSpec';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { writeAudit } from '@/lib/audit';
import { handleError } from '@/lib/api';
import { roundsCsv, ROUNDS_EXPORT_MAX } from '@/lib/adminRoundExport';

/**
 * 游戏注单**导出 CSV**(PRD `docs/prd/2026-09-13-rounds-richer-fields.md` §3.5)。
 *
 * ── 为什么要有:列表放不下 ──────────────────────────────────────────────────
 * 对照件(别家平台导出的大额注单表)有 19 个有效列,而后台列表受列宽约束
 * (`.claude/rules/admin-design.md`:列宽之和超出容器就挂横滚)最多摆得下十来列。
 * 导出不受这个限制,所以「字段要比对照件更全」这个目标**主要由这条路兑现**。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **筛选与列表页同一份解析**(`parseRoundsQuery`)—— 运营看到「共 N 局」,
 *    导出的就该是那 N 局。各写一遍的形态是按钮说 300、导出来 280,查不出差在哪。
 * ② **金额一律纯数字、不带货币符号**(`money.ts` 铁律:符号只由展示组件出)。
 *    币种单独一列。带符号的值在 Excel 里是文本,一列数字里混进文本没法求和。
 * ③ **时间按租户时区**,且**表头写明是哪个时区** —— 对照件表头写的是
 *    「下注时间(美东)」,那是对的做法:不写的话跨时区的人会按自己的时区读。
 *
 * ── 留痕 ────────────────────────────────────────────────────────────────────
 * 导出含**玩家 IP**(PO 2026-09-13 明确要带)。这一份文件离开系统之后我方就管不着了,
 * 所以**谁在什么时候导了哪个窗口的多少行**必须留下来 —— 与后台其它批量动作同一个出口
 * (`writeAudit`),不另造一套。
 */
export async function GET(req: Request) {
  try {
    const { tenantFilter, operator } = await adminScope('rounds.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const q = parseRoundsQuery((k) => sp.get(k));
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    const tzOffsetMin = tenant ? tenantTzOffsetMin(tenant) : undefined;

    // **不复用列表的分页**:列表 20 条/页,导出要的是筛选命中的全集。
    // 走取数层的「导出全集」入参(`exportMax`),**不经分页解析** —— 原来传 2 万条的页大小进
    // 分页解析,超过 100 就回落成 20,导出永远只有 20 行(盘点 #4)。
    // 上限是硬的:命中数超过它,取数层抛 `RoundsExportTooLargeError`(业务拒绝,人话透出),不截断。
    const { rounds, total } = await listAdminRounds({
      tenantFilter,
      category: q.category, vendorAxis: q.vendorAxis, game: q.game,
      user: q.user, roundId: q.roundId, status: q.status,
      from: q.from, to: q.to,
      exportMax: ROUNDS_EXPORT_MAX,
      tzOffsetMin,
    });

    const csv = roundsCsv(rounds, tzOffsetMin ?? 0);
    const stamp = new Date().toISOString().slice(0, 10);

    await writeAudit({
      tenantId: operator.tenantId,
      actorLabel: operator.email,
      action: 'rounds.export',
      targetType: 'rounds',
      // 窗口与行数一起记:事后只知道「导过一次」而不知道导了什么,等于没记。
      targetId: `rows=${rounds.length}/total=${total} from=${q.from ?? '-'} to=${q.to ?? '-'} withIp=1`,
    });

    return new Response(csv, {
      status: 200,
      headers: {
        // `﻿` BOM 在 `roundsCsv` 里加 —— Excel 不认 UTF-8 无 BOM,中文会是乱码。
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rounds-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
