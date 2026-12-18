/**
 * 对拍台:把「服务器进程时区」迁到「租户时区」之前,先证明它在现网配置下是恒等的。
 *
 * 覆盖(每加一批就加一节,**旧的一节不许删** —— 删了就再也复核不了那次迁移):
 *   ① 亏损返现的周期键与窗口(批六,2026-08-12)
 *   ② 签到的日界(批三,2026-08-12)
 *
 * ── 为什么必须有这个脚本 ────────────────────────────────────────────────────
 * 周期键是幂等锚的组成部分(`sourceRef = "{periodKey}:{userId}"`),生产上已有存量行。
 * 键只要变一个字节,历史锚全部失配 → **同一期返现重发一遍**(#219 那次 P0 的形态)。
 *
 * 「现在服务器钟 = 租户钟 = UTC+8,所以是恒等变换」是**推理**;这个脚本是**证据**。
 * 推理会漏掉的东西很具体:比如某个租户的 config 里 timezone 被配成了别的值、
 * 或者进程 TZ 与我以为的不一样 —— 两者任一成立,恒等就不成立,而没有任何东西会报错。
 *
 * ── 只读 ────────────────────────────────────────────────────────────────────
 * 本脚本对数据库只做一次 `SELECT id, slug, config FROM "Tenant"`。不写、不改、不迁移。
 * 默认连 `DATABASE_URL`(生产 `betting`)—— 对拍必须拿**真实租户配置**跑,
 * 拿测试库的租户跑等于没对拍。
 *
 * 用法:`npx tsx scripts/tz-migration-parity.ts`
 */
import { PrismaClient } from '@prisma/client';
import { previousPeriodTz, tenantDayKey } from '../src/lib/cashbackPeriods';
import { tzDayStartUtc } from '../src/lib/reportWindow';

const prisma = new PrismaClient();

// ── 旧实现的**冻结快照**(2026-08-12 迁移前逐字复制)──────────────────────────
//
// 为什么复制而不是 import:迁移后 `src/lib/cashbackPeriods.ts` 里的服务器钟一族
// 就删掉了 —— 而删掉之后这个脚本要么跟着删、要么就再也跑不起来。
// 两个都不好:**删掉测试载体正是本项目吃过四次亏的形态**(声称已验证,而载体早没了)。
// 冻结在这里之后,任何时候都能重新复核一次「当年那次迁移到底是不是恒等的」。
//
// ⚠️ 这份快照**不许"顺手更新"**。它的意义就在于停在 2026-08-12 那一刻的样子。

function oldStartOfLocalDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function oldYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function oldStartOfLocalWeek(d: Date): Date {
  const x = oldStartOfLocalDay(d);
  const isoIdx = (x.getDay() + 6) % 7;
  return new Date(x.getTime() - isoIdx * 86_400_000);
}
function oldPreviousPeriod(period: string, now: Date): { start: Date; end: Date; key: string } {
  if (period === 'DAILY') {
    const end = oldStartOfLocalDay(now);
    const start = new Date(end.getTime() - 86_400_000);
    return { start, end, key: `D:${oldYmd(start)}` };
  }
  const end = oldStartOfLocalWeek(now);
  const start = new Date(end.getTime() - 7 * 86_400_000);
  return { start, end, key: `W:${oldYmd(start)}~${oldYmd(new Date(end.getTime() - 86_400_000))}` };
}

// 签到的旧实现(批三,2026-08-12 迁移前逐字复制)。注意 0 基月 —— 那是它原本的样子。
function oldCheckinDayStr(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function oldCheckinSameDay(a: Date, b: Date): boolean {
  return oldCheckinDayStr(a) === oldCheckinDayStr(b);
}
function oldCheckinIsYesterday(prev: Date, now: Date): boolean {
  const y = new Date(now); y.setDate(now.getDate() - 1);
  return oldCheckinSameDay(prev, y);
}

// 新实现(与 `src/lib/checkin.ts` 同构;这里不 import 是因为那个文件带 `server-only`)。
function newCheckinSameDay(a: Date, b: Date, tz: number): boolean {
  return tenantDayKey(a, tz) === tenantDayKey(b, tz);
}
function newCheckinIsYesterday(prev: Date, now: Date, tz: number): boolean {
  return newCheckinSameDay(prev, new Date(tzDayStartUtc(now, tz).getTime() - 86_400_000), tz);
}

/** 取样密度:90 天 × 每天 8 个时刻(每 3 小时)。
 *  **不能只取每天同一个钟点** —— 日界差异恰恰只在特定小时显现,
 *  只采样中午的话,UTC+8 与 UTC 的差别会整整 90 天都看不出来。 */
const DAYS = 90;
const HOURS_STEP = 3;

function tzOf(config: unknown): number {
  const cfg = config as Record<string, unknown> | null;
  const v = cfg && typeof cfg.timezone === 'number' ? cfg.timezone : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 480;
}

function fmt(r: { start: Date; end: Date; key: string }): string {
  return `${r.key}|${r.start.toISOString()}|${r.end.toISOString()}`;
}

async function main() {
  const started = new Date();
  console.log('对拍:返现周期键 服务器钟 vs 租户钟');
  console.log(`进程时区 = ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
    + ` (偏移 ${-started.getTimezoneOffset()} 分) · TZ 环境变量 = ${process.env.TZ ?? '(未设)'}`);

  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, config: true } });

  // ── 前置断言:夹具真的能产出所需的区分度 ────────────────────────────────
  // 没有这一条的话,库里一个租户都没有时脚本会「0 处不一致」全绿通过 ——
  // 而绿的理由与要验的东西完全无关(纪律:前置断言 = 夹具足够)。
  if (tenants.length === 0) {
    console.error('✗ 库里一个租户都没有 —— 对拍面是空的,这不是"通过"');
    process.exit(1);
  }

  // 把每个租户配的时区打出来 —— 对拍报告必须能看出「是拿哪些配置跑的」,
  // 否则「通过」只是一个数字,没人能复核它覆盖了什么。
  for (const t of tenants) {
    const cfg = t.config as Record<string, unknown> | null;
    const raw = cfg && typeof cfg.timezone === 'number' ? String(cfg.timezone) : '(未配 → 回落 480)';
    console.log(`  租户 ${t.slug.padEnd(14)} timezone = ${raw}`);
  }

  let checked = 0;
  const mismatches: string[] = [];
  const now = new Date();

  for (const t of tenants) {
    const tz = tzOf(t.config);
    for (let d = 0; d < DAYS; d++) {
      for (let h = 0; h < 24; h += HOURS_STEP) {
        const at = new Date(now.getTime() - d * 86_400_000);
        at.setUTCHours(h, 0, 0, 0);
        for (const period of ['DAILY', 'WEEKLY'] as const) {
          const oldR = oldPreviousPeriod(period, at);
          const newR = previousPeriodTz(period, at, tz);
          checked++;
          if (fmt(oldR) !== fmt(newR)) {
            mismatches.push(
              `${t.slug}(tz=${tz}) ${period} @${at.toISOString()}\n`
              + `    旧 ${fmt(oldR)}\n    新 ${fmt(newR)}`,
            );
          }
        }
      }
    }
  }

  // ── ② 签到:日界必须逐时刻一致(批三)────────────────────────────────────
  //
  // **这里对的不是"键相同"** —— 键的格式本来就从 `2026-7-12`(0 基月)换成了
  // `2026-08-12`。要对的是**两个判据的结论**:「今天签过没」`isSameDay` 与
  // 「昨天签的吗」`isYesterday`。这两条才是决定"发不发这一笔"的东西;
  // 键只是同日重复点击的第二道兜底,而第一道闸两边都走同一个函数。
  //
  // 采样密度必须细到能撞上日界:每 15 分钟一次。只采整点的话,
  // 一个"日界偏了半小时"的实现会 100% 通过(而半小时偏移的时区真实存在)。
  const CHECKIN_DELTAS_MS = [
    -60_000, // 1 分钟前(同日)
    -3_600_000, // 1 小时前
    -12 * 3_600_000, // 12 小时前 —— 最容易跨日界的一档
    -86_400_000, // 整 24 小时前
    -25 * 3_600_000,
    -36 * 3_600_000,
    -48 * 3_600_000, // 前天:两个判据都该是 false
  ];
  let checkinChecked = 0;
  const checkinMismatch: string[] = [];
  for (const t of tenants) {
    const tz = tzOf(t.config);
    for (let d = 0; d < DAYS; d++) {
      for (let m = 0; m < 24 * 60; m += 15) {
        const at = new Date(now.getTime() - d * 86_400_000);
        at.setUTCHours(Math.floor(m / 60), m % 60, 0, 0);
        for (const delta of CHECKIN_DELTAS_MS) {
          const prev = new Date(at.getTime() + delta);
          checkinChecked += 2;
          const sameOld = oldCheckinSameDay(prev, at);
          const sameNew = newCheckinSameDay(prev, at, tz);
          if (sameOld !== sameNew) {
            checkinMismatch.push(`${t.slug} isSameDay @${at.toISOString()} Δ${delta / 3_600_000}h:旧 ${sameOld} / 新 ${sameNew}`);
          }
          const yestOld = oldCheckinIsYesterday(prev, at);
          const yestNew = newCheckinIsYesterday(prev, at, tz);
          if (yestOld !== yestNew) {
            checkinMismatch.push(`${t.slug} isYesterday @${at.toISOString()} Δ${delta / 3_600_000}h:旧 ${yestOld} / 新 ${yestNew}`);
          }
        }
      }
    }
  }
  console.log(`② 签到日界   比对 ${checkinChecked} 次 · 不一致 ${checkinMismatch.length}`);

  // ── 反向断言:新实现真的在用那个参数 ──────────────────────────────────────
  // 只有正向对拍的话,一个**完全忽略 tzOffsetMin、内部照抄旧实现**的新函数
  // 会 100% 通过 —— 而那正是最坏的结果:对拍全绿,迁移等于没做,
  // 接第一个非 UTC+8 租户时才发现(纪律 ②⁶:走到了那一行 ≠ 结果有差异)。
  const probe = new Date('2026-08-12T02:00:00Z'); // 北京 10:00 / 纽约(UTC-5)前一天 21:00
  const cn = previousPeriodTz('DAILY', probe, 480);
  const ny = previousPeriodTz('DAILY', probe, -300);
  const sameKey = cn.key === ny.key;
  // 签到侧同样要探一次:两个时区下「昨天」必须指向不同的日子。
  const ckCn = tenantDayKey(probe, 480);
  const ckNy = tenantDayKey(probe, -300);
  const sameCheckinDay = ckCn === ckNy;

  console.log(`\n① 返现周期键 租户数 = ${tenants.length} · 比对 ${checked} 次 · 不一致 ${mismatches.length}`);
  console.log(`时区敏感性探针:周期键 UTC+8 → ${cn.key} · UTC-5 → ${ny.key} · 相同 = ${sameKey}`);
  console.log(`               签到日 UTC+8 → ${ckCn} · UTC-5 → ${ckNy} · 相同 = ${sameCheckinDay}`);

  let failed = false;
  if (checkinMismatch.length > 0) {
    failed = true;
    console.error(`\n✗ 签到日界有 ${checkinMismatch.length} 处不一致 —— 迁移会改变「今天签过没」的判定。`);
    for (const m of checkinMismatch.slice(0, 20)) console.error('  ' + m);
  }
  if (sameCheckinDay) {
    failed = true;
    console.error('\n✗ 签到日键对时区不敏感 —— 换个时区算出同一天,说明参数没真正参与运算。');
  }
  if (mismatches.length > 0) {
    failed = true;
    console.error(`\n✗ 有 ${mismatches.length} 处键/窗口不一致 —— **恒等变换的前提不成立**。`);
    console.error('  直接迁移会让生产上的幂等锚失配,同一期返现重发一遍。停下来重新设计。\n');
    for (const m of mismatches.slice(0, 20)) console.error('  ' + m);
    if (mismatches.length > 20) console.error(`  …还有 ${mismatches.length - 20} 处`);
  }
  if (sameKey) {
    failed = true;
    console.error('\n✗ 新实现对时区不敏感 —— 换个时区算出同一个键。');
    console.error('  这说明 tzOffsetMin 参数没有真正参与运算,迁移是假的(对拍会永远全绿)。');
  }

  if (failed) process.exit(1);
  console.log('\n✓ 对拍通过');
  console.log('  ① 返现:现网每个租户 × 最近 90 天 × 每 3 小时,新旧实现的 {start,end,key} 逐字节相同');
  console.log('  ② 签到:同上范围 × 每 15 分钟 × 7 个时间差,`isSameDay` / `isYesterday` 两个判据结论完全一致');
  console.log('  且两处都确实按传入的时区切日(不是无视参数)。→ 迁移在当前配置下是恒等变换。');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
