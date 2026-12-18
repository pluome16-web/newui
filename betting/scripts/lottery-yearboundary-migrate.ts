// 存量折算:把六合彩「生肖 / 五行年映射」的年界 `startAt` 统一成 **UTC+8 当天零点**
// (T21 · Q-8,PRD 2026-09-12-lottery-draw-date §3.1b)。
//
// 用法(**默认 dry-run,不写库**):
//   npx tsx scripts/lottery-yearboundary-migrate.ts
//   npx tsx scripts/lottery-yearboundary-migrate.ts --apply
//
// ── 为什么要折算 ────────────────────────────────────────────────────────────
// 配置页原来是 `DatePicker showTime` + `d.toISOString()` —— 落库的是**运营浏览器本地时区**
// 解释出的瞬间。运营在 UTC+9 的机器上选「2027-02-07 00:00」会存成 `2027-02-06T15:00Z`,
// 按 UTC+8 折日历日得 **02-06**,**年界差一天** —— 而整期的生肖、家野肖、本命肖赔率都挂在
// 这一天上。输入框已改成只选日期,这个脚本处理的是**改之前存下来的那些行**。
//
// ⚠️ **折算前把每条的前后值列出来给运营看一眼**,不静默改写别人配的东西(与回填同一条规矩)。
// 折算**不改变任何一条的日历日**(`lotteryDayOf` 的结果前后相同),只是把时刻规整到那一天的
// 香港零点 —— 所以生肖年的判定结果不会因为这次折算而变。真正修掉的是「以后再改一次会漂」。
//
// **幂等**:已经是 UTC+8 零点的行不动;重跑一次改 0 行。
//
// ── 两类变更,只有一类要运营判断(2026-09-13 线上 dry-run 实撞)────────────────
// 线上唯一一条是 `2026-02-16T16:00:00.400Z` —— 香港墙钟就是 00:00,只多了 400 毫秒。
// 原来的打印把它和「别的时区配的」混在一起,无条件打出「每条墙钟都不是 00:00」的警告,
// 而墙钟又只显示到分钟、那 400 毫秒看不见 —— 警告与同屏的「00:00」自相矛盾,
// 运营被引导去怀疑并改动一个**正确的**年界。所以分两类(判定在 `classifyYearBoundary`):
//   · `offClock`  —— 香港墙钟(分钟级)不是 00:00:当年可能在别的时区配的,**要运营逐条确认**;
//   · `precision` —— 墙钟是 00:00、只差秒 / 毫秒:纯精度规整,不涉及日期判断,**不触发警告**。

import { prisma } from '../src/lib/prisma';
import { normalizeYearMappings, lotteryDayOf, yearBoundaryStartAt, LOTTERY_DAY_TZ_OFFSET_MIN } from '../src/lib/lotteryConfig';

export type BoundaryKind = 'offClock' | 'precision';

export interface BoundaryClass {
  kind: BoundaryKind;
  /** 年界那一天(UTC+8 日历日),折算前后相同。 */
  day: string;
  /** 折算后的 `startAt`(那一天的香港零点)。 */
  after: string;
  /** 折算前那个瞬间的**香港墙钟**,显示到毫秒 —— 只到分钟的话,`precision` 那一类的差异看不见。 */
  beforeHkClock: string;
}

export interface BoundaryChange extends BoundaryClass {
  tenantId: string; lotteryCode: string; zodiacYear: string; before: string;
}

/**
 * 一条年界要不要规整、属于哪一类。已经是香港零点 → `null`(不进变更)。
 *
 * 纯函数(无 IO):口径仍是 `lotteryDayOf` + `yearBoundaryStartAt`,这里只多判一件事 ——
 * 把折算前的瞬间**截到分钟**之后,是否已经等于那一天的香港零点。
 */
export function classifyYearBoundary(startAt: string): BoundaryClass | null {
  const ms = Date.parse(startAt);
  const day = lotteryDayOf(new Date(ms));
  const after = yearBoundaryStartAt(day);
  if (after === startAt) return null;
  const hkMs = ms + LOTTERY_DAY_TZ_OFFSET_MIN * 60_000;
  const beforeHkClock = new Date(hkMs).toISOString().slice(0, 23).replace('T', ' ');
  const floorToMinute = ms - (((ms % 60_000) + 60_000) % 60_000);
  const kind: BoundaryKind = floorToMinute === Date.parse(after) ? 'precision' : 'offClock';
  return { kind, day, after, beforeHkClock };
}

export async function migrateYearBoundaries(apply: boolean): Promise<{ rows: number; changes: BoundaryChange[] }> {
  const cfgs = await prisma.lotteryConfig.findMany({ select: { tenantId: true, lotteryCode: true, yearMappings: true } });
  const changes: BoundaryChange[] = [];
  let rows = 0;

  for (const c of cfgs) {
    // 先 normalize:过滤非法项 / 排序的口径与服务层一致,不在这里另写一份。
    const ms = normalizeYearMappings(c.yearMappings);
    if (ms.length === 0) continue;
    let touched = false;
    const next = ms.map((m) => {
      const cls = classifyYearBoundary(m.startAt);
      if (!cls) return m;
      touched = true;
      changes.push({ tenantId: c.tenantId, lotteryCode: c.lotteryCode, zodiacYear: m.zodiacYear, before: m.startAt, ...cls });
      return { ...m, startAt: cls.after };
    });
    if (touched) {
      rows++;
      if (apply) {
        await prisma.lotteryConfig.update({
          where: { tenantId_lotteryCode: { tenantId: c.tenantId, lotteryCode: c.lotteryCode } },
          data: { yearMappings: next as unknown as object },
        });
      }
    }
  }
  return { rows, changes };
}

/** 报告文本(纯函数,便于测试「警告只在有 offClock 时出现、且只列 offClock」)。 */
export function renderYearBoundaryReport(changes: readonly BoundaryChange[], rows: number, apply: boolean): string[] {
  const out: string[] = [];
  const offClock = changes.filter((ch) => ch.kind === 'offClock');
  const precision = changes.length - offClock.length;
  out.push(`年界折算${apply ? '(本次会写库)' : '(dry-run,不写库)'}:${changes.length} 条年界要规整,涉及 ${rows} 份租户配置`
    + (changes.length > 0 ? `(其中 ${offClock.length} 条需要确认日期 · ${precision} 条只是去掉秒以下精度)` : ''));
  for (const ch of changes) {
    out.push(`  ${ch.tenantId} ${ch.lotteryCode} ${ch.zodiacYear}`);
    out.push(`      折算前:${ch.before}(香港墙钟 ${ch.beforeHkClock})`);
    if (ch.kind === 'precision') {
      out.push(`      折算后:${ch.after}(香港 ${ch.day} 00:00)—— 仅去掉秒以下精度,不涉及日期判断,年界仍是 ${ch.day}`);
    } else {
      out.push(`      折算后:${ch.after}(香港 ${ch.day} 00:00)—— **年界那一天不变,仍是 ${ch.day}**;⚠️ 香港墙钟不是 00:00,见下方`);
    }
  }
  if (changes.length === 0) out.push('  没有要改的 —— 所有年界已经是香港零点。');
  if (offClock.length > 0) {
    // ⚠️ 这一步**只规整格式,不纠正历史误配**:脚本不可能知道运营当年想选的是哪一天。
    // 「香港墙钟」不是 00:00 的那几条,正是当年可能在别的时区配的 —— 运营要自己判断
    // 「我当时想设的是这一天,还是它的前 / 后一天」,判错就换配置页改,别指望脚本替他改。
    out.push('');
    out.push(`⚠️ 下面 ${offClock.length} 条的「香港墙钟」不是 00:00 —— 说明这一条当年很可能是在**别的时区**配的:`);
    for (const ch of offClock) out.push(`   · ${ch.tenantId} ${ch.lotteryCode} ${ch.zodiacYear}:香港墙钟 ${ch.beforeHkClock} → 年界按 ${ch.day} 算`);
    out.push('   脚本只把时刻规整到那一天的香港零点,**不会替你改成另一天**(它不可能知道你当年想选哪天)。');
    out.push('   请逐条确认「年界那一天」就是你要的那天;不是的话,折算之后去「六合彩配置」页改成对的日期。');
  }
  if (!apply) out.push('', '这是 dry-run。请运营确认上面的对照后,加 --apply 再跑一次。');
  return out;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { rows, changes } = await migrateYearBoundaries(apply);
  for (const line of renderYearBoundaryReport(changes, rows, apply)) console.log(line);
}

if (process.argv[1] && process.argv[1].includes('lottery-yearboundary-migrate')) {
  main().then(() => prisma.$disconnect()).catch((e) => { console.error(e); process.exit(1); });
}
