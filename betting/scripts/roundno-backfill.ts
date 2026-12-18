/**
 * 给**存量注单**补注单号(2026-09-10,战役「注单编号与状态」T04)。
 *
 * 为什么需要它:T03 让新下的注在下注那一刻拿号,老局第一次被派彩 / 退款 / 作废碰到时补号 ——
 * 但大量老局**永远不会再被碰到**(早就结算完了)。不跑这条命令,那些注单在后台 / 玩家端 / 客服那里
 * 永远是「编号未分配」、客服按号也查不到 —— **不报错**,所以它在交接文档 §3。
 *
 * 用法(跑在哪个库由 DATABASE_URL 决定):
 *   npm run roundno:backfill                    # 只报数:每租户 × 三条线的 总局数 / 已有号 / 待补,不写库
 *   npm run roundno:backfill -- --write         # 真写
 *   选项:--tenant <租户 id> 只跑一个租户 · --batch N 每批 N 行(默认 500)· --max N 最多补 N 个号就停
 *
 * ── 四条性质,照着它判断能不能重跑 ─────────────────────────────────────────
 * ① **默认只报数**,加 `--write` 才写;写也**只写 `RoundNo` 一张表**,业务表只读。
 * ② **发号一律走 `roundNo.ts`**(与线上同一套),锚与日期段和线上逐字同源:
 *    · 自研:锚 = `GameRound.id`,日期段 = 这一局的 `createdAt`;
 *    · 三方:**按局补,不按笔补** —— 只从 `type = 'BET'` 的行出发(一笔下注都没有的局不是注单,D-124),
 *      锚**只经 `providerRoundKey`** 算(不在 SQL 里拼),日期段 = 这一局第一笔下注的落库时刻(D-128 ⑤,
 *      `ensureProviderRoundNo` 自己按局内最早的 BET 取);
 *    · 六合彩:锚**只经 `lotteryAnchorKey`** —— 有 `groupId` 的一组一个号(日期段 = 组内最早一注),
 *      没有的老注一注一个号(D-129)。
 *    日期段都按**租户时区**切(`reportTzOf`,每个租户取一次)。
 * ③ **可重跑、可中断续跑**:幂等靠 `RoundNo` 的 `(tenantId, source, anchorKey)` 唯一锚,不靠进度文件。
 *    中途 Ctrl-C / 崩了,再跑一次从头扫,只补还没号的。与线上同时发号也安全:同一个锚两边同时到,
 *    `createMany({ skipDuplicates })` + 按锚回读保证只有一个号。
 * ④ **分批**:每条线按主键游标分页(每批 `take` N 行),不把任何一条线的全部行一次读进内存;
 *    **不开事务** —— 每个号是一次独立的插入,不锁任何业务表。
 *
 * ── 报数口径 ────────────────────────────────────────────────────────────────
 * · 「待补」按源行逐局算(源行还在、这一局还没号)—— 就是 `--write` 会补的数。
 * · 「已有号」取登记表里这一线的号数。**含源行已被归档删除的局**(`detail-archive` 按 180 天删终态的
 *   `GameRound` / `LotteryBet`,号不删),所以它可能比「源行里有号的局」多。总局数 = 已有号 + 待补。
 * · 报数时待补局的锚要在内存里**跨批去重**(一局的几笔下注可能落在不同批)。它只装**还没号**的局:
 *   T03 上线后新局在下注那一刻就有号,所以待补只可能是上线前的老局,量有上限。
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { RoundNoSource } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { ensureRoundNo, ensureProviderRoundNo, lotteryAnchorKey } from '../src/lib/roundNo';
import { isValidRoundNo } from '../src/lib/roundNoSpec';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { reportTzOf } from '../src/lib/reportTz';

export const DEFAULT_BATCH = 500;

export interface BackfillOptions {
  /** 默认 false —— 不带 `--write` 绝不写库。 */
  write: boolean;
  batch: number;
  tenantId: string | null;
  max: number | null;
}

const USAGE = '用法:npm run roundno:backfill [-- --write] [--tenant <租户 id>] [--batch N] [--max N]';

function positiveInt(flag: string, v: string | undefined): number {
  if (v === undefined || !/^[1-9]\d*$/.test(v)) {
    throw new Error(`${flag} 要一个正整数,收到 ${JSON.stringify(v)}。${USAGE}`);
  }
  return Number(v);
}

/**
 * 解析命令行。**默认只报数**:要写库必须显式带 `--write`。
 * 认不出的参数直接报错 —— 拼错的 `--tenat` 被静默忽略的话,命令会去跑**全部**租户。
 */
export function parseBackfillArgs(argv: readonly string[]): BackfillOptions {
  const opts: BackfillOptions = { write: false, batch: DEFAULT_BATCH, tenantId: null, max: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string | undefined => {
      if (inline !== undefined) return inline;
      i += 1;
      return argv[i];
    };
    switch (flag) {
      case '--write':
        if (inline !== undefined) throw new Error(`--write 不带值。${USAGE}`);
        opts.write = true;
        break;
      case '--tenant': {
        const v = value();
        if (!v || v.startsWith('--')) throw new Error(`--tenant 要一个租户 id。${USAGE}`);
        opts.tenantId = v;
        break;
      }
      case '--batch':
        opts.batch = positiveInt('--batch', value());
        break;
      case '--max':
        opts.max = positiveInt('--max', value());
        break;
      default:
        throw new Error(`认不出的参数 ${JSON.stringify(arg)}。${USAGE}`);
    }
  }
  return opts;
}

export const LINE_LABEL: Record<RoundNoSource, string> = { INHOUSE: '自研', PROVIDER: '三方', LOTTERY: '六合彩', MINIGAME: '小游戏' };

interface SourceRow { id: string; userId: string }

/** 一条线怎么读源行、怎么算锚、怎么发号。三条线各一份,见下方 `INHOUSE` / `PROVIDER` / `LOTTERY`。 */
interface LineSpec<R extends SourceRow> {
  source: RoundNoSource;
  describeRows: (n: number) => string;
  countRows: (tenantId: string) => Promise<number>;
  /** 一批源行:主键游标(`id > after`)+ `take`。 */
  page: (tenantId: string, after: string | null, take: number) => Promise<R[]>;
  anchorOf: (r: R) => string;
  /** 给这一局发号(已有就沿用)。返回 null = 这一局不该有号(三方:局内一笔下注都没有)。 */
  issue: (tenantId: string, r: R, anchorKey: string, tzOffsetMin: number) => Promise<string | null>;
}

interface Unit { anchorKey: string; issue: (tzOffsetMin: number) => Promise<string | null> }
interface Batch { rowCount: number; last: string | null; units: Unit[] }
interface Line {
  source: RoundNoSource;
  describeRows: (n: number) => string;
  countRows: (tenantId: string) => Promise<number>;
  page: (tenantId: string, after: string | null, take: number) => Promise<Batch>;
}

/** 把一条线的源行按锚**批内去重**(同一局的几笔下注只发一次);跨批的重复靠登记表的唯一锚兜住。 */
function defineLine<R extends SourceRow>(spec: LineSpec<R>): Line {
  return {
    source: spec.source,
    describeRows: spec.describeRows,
    countRows: spec.countRows,
    async page(tenantId, after, take) {
      const rows = await spec.page(tenantId, after, take);
      const byAnchor = new Map<string, R>();
      for (const r of rows) {
        const k = spec.anchorOf(r);
        if (!byAnchor.has(k)) byAnchor.set(k, r);
      }
      return {
        rowCount: rows.length,
        last: rows.length > 0 ? rows[rows.length - 1].id : null,
        units: [...byAnchor].map(([anchorKey, r]) => ({
          anchorKey, issue: (tz: number) => spec.issue(tenantId, r, anchorKey, tz),
        })),
      };
    },
  };
}

const INHOUSE = defineLine({
  source: 'INHOUSE',
  describeRows: (n) => `源行:局 ${n} 行`,
  countRows: (tenantId) => prisma.gameRound.count({ where: { tenantId } }),
  page: (tenantId, after, take) => prisma.gameRound.findMany({
    where: { tenantId, ...(after === null ? {} : { id: { gt: after } }) },
    orderBy: { id: 'asc' }, take,
    select: { id: true, userId: true, createdAt: true },
  }),
  // 锚 = 这一局的 id —— 与 playGame 下注发号同源。
  anchorOf: (r) => r.id,
  issue: (tenantId, r, anchorKey, tz) => ensureRoundNo(prisma, {
    tenantId, source: 'INHOUSE', anchorKey, userId: r.userId, at: r.createdAt, tzOffsetMin: tz,
  }),
});

const PROVIDER = defineLine({
  source: 'PROVIDER',
  describeRows: (n) => `源行:下注 ${n} 笔(号按局发,一局可能有多笔)`,
  countRows: (tenantId) => prisma.providerTransaction.count({ where: { tenantId, type: 'BET' } }),
  // 只从 BET 行出发:一笔下注都没有的局(纯入账 / 调整)天然不在回填面里(D-124)。
  page: (tenantId, after, take) => prisma.providerTransaction.findMany({
    where: { tenantId, type: 'BET', ...(after === null ? {} : { id: { gt: after } }) },
    orderBy: { id: 'asc' }, take,
    select: { id: true, provider: true, userId: true, gameCode: true, roundRef: true, txRef: true },
  }),
  // 按局补:锚只经 providerRoundKey(与下注发号、派彩补号同一个函数)—— 同一局多笔下注 → 同一个锚。
  anchorOf: (r) => providerRoundKey(r),
  // 日期段 = 这一局第一笔下注的落库时刻(D-128 ⑤):ensureProviderRoundNo 自己按局内最早的 BET 取,
  // 它内部也用 providerRoundKey 算锚 —— 传这一行自己的局号进去,不许改成按笔(roundRef 置空)。
  issue: (tenantId, r, _anchorKey, tz) => ensureProviderRoundNo(prisma, {
    tenantId, provider: r.provider, userId: r.userId, gameCode: r.gameCode, roundRef: r.roundRef, txRef: r.txRef,
  }, tz),
});

const LOTTERY = defineLine({
  source: 'LOTTERY',
  describeRows: (n) => `源行:注单 ${n} 注(有 groupId 的一组一个号,没有的一注一个号)`,
  countRows: (tenantId) => prisma.lotteryBet.count({ where: { tenantId } }),
  page: (tenantId, after, take) => prisma.lotteryBet.findMany({
    where: { tenantId, ...(after === null ? {} : { id: { gt: after } }) },
    orderBy: { id: 'asc' }, take,
    select: { id: true, userId: true, groupId: true, createdAt: true },
  }),
  // 锚规则只在 lotteryAnchorKey 一处(D-129),与 placeBets 发号同一个函数。
  anchorOf: (r) => lotteryAnchorKey(r),
  issue: async (tenantId, r, anchorKey, tz) => {
    // 日期段 = 这一组最早一注的落库时刻。组里的注可能落在别的批,所以按组查一次,不拿本批这一行凑。
    const first = r.groupId
      ? await prisma.lotteryBet.findFirst({
        where: { tenantId, groupId: r.groupId }, orderBy: { createdAt: 'asc' }, select: { createdAt: true },
      })
      : null;
    return ensureRoundNo(prisma, {
      tenantId, source: 'LOTTERY', anchorKey, userId: r.userId, at: first?.createdAt ?? r.createdAt, tzOffsetMin: tz,
    });
  },
});

const LINES: readonly Line[] = [INHOUSE, PROVIDER, LOTTERY];

/**
 * 逐批走完一条线。**游标必须前进**:这一批的最后一行与上一批相同,就是每次都在重取同一批 ——
 * 不拦的话命令会永远跑下去(报数时待补数不变,看起来像「卡住了」,而不是报错)。
 */
async function* walk(line: Line, tenantId: string, take: number): AsyncGenerator<Batch> {
  let after: string | null = null;
  let prevLast: string | null = null;
  for (;;) {
    const b = await line.page(tenantId, after, take);
    if (b.rowCount === 0) return;
    if (b.last !== null && b.last === prevLast) {
      throw new Error(`[${LINE_LABEL[line.source]}] 游标没有前进(停在 ${prevLast})—— 每批都在重取同一批行,这条命令会永远跑下去`);
    }
    prevLast = b.last;
    yield b;
    after = b.last;
  }
}

/** 这一批锚里哪些已经有号(一次查,`in` 的长度 ≤ 批大小)。 */
async function numberedAmong(tenantId: string, source: RoundNoSource, anchors: string[]): Promise<Set<string>> {
  if (anchors.length === 0) return new Set();
  const rows = await prisma.roundNo.findMany({
    where: { tenantId, source, anchorKey: { in: anchors } },
    select: { anchorKey: true },
  });
  return new Set(rows.map((r) => r.anchorKey));
}

export interface TierReport {
  tenantId: string;
  slug: string;
  source: RoundNoSource;
  /** 源行数(自研 = 局 · 三方 = BET 笔数 · 六合彩 = 注)。 */
  rows: number;
  /** 登记表里这一线的号数(含源行已归档的局)。 */
  numbered: number;
  /** 源行还在、还没号的局数 —— `--write` 会补的数。 */
  pending: number;
}

interface TenantRef { id: string; slug: string }

async function countTier(line: Line, t: TenantRef, take: number): Promise<TierReport> {
  const rows = await line.countRows(t.id);
  const numbered = await prisma.roundNo.count({ where: { tenantId: t.id, source: line.source } });
  const missing = new Set<string>();
  for await (const b of walk(line, t.id, take)) {
    const have = await numberedAmong(t.id, line.source, b.units.map((u) => u.anchorKey));
    for (const u of b.units) if (!have.has(u.anchorKey)) missing.add(u.anchorKey);
  }
  return { tenantId: t.id, slug: t.slug, source: line.source, rows, numbered, pending: missing.size };
}

function tzLabel(min: number): string {
  const sign = min < 0 ? '-' : '+';
  const abs = Math.abs(min);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

async function report(tenants: TenantRef[], take: number, log: (s: string) => void): Promise<TierReport[]> {
  const out: TierReport[] = [];
  for (const t of tenants) {
    log(`租户 ${t.slug}(${t.id})· 时区 ${tzLabel(await reportTzOf(t.id))}`);
    for (const line of LINES) {
      const r = await countTier(line, t, take);
      out.push(r);
      log(`  ${LINE_LABEL[line.source]}  总局数 ${r.numbered + r.pending} · 已有号 ${r.numbered} · 待补 ${r.pending} · ${line.describeRows(r.rows)}`);
    }
  }
  return out;
}

interface Budget { left: number | null }

async function writeTier(
  line: Line, t: TenantRef, tz: number, take: number, budget: Budget, log: (s: string) => void,
): Promise<{ issued: number; skipped: number; stopped: boolean }> {
  const total = await line.countRows(t.id);
  let processed = 0;
  let issued = 0;
  let skipped = 0;
  for await (const b of walk(line, t.id, take)) {
    const have = await numberedAmong(t.id, line.source, b.units.map((u) => u.anchorKey));
    let got = 0;
    let stopped = false;
    for (const u of b.units) {
      if (have.has(u.anchorKey)) continue;
      if (budget.left !== null && budget.left <= 0) { stopped = true; break; }
      const no = await u.issue(tz);
      if (no === null) { skipped += 1; continue; }
      if (!isValidRoundNo(no)) {
        throw new Error(`[${LINE_LABEL[line.source]}] 发出的号形态不对:${no}(租户 ${t.slug} · 锚 ${u.anchorKey})`);
      }
      got += 1;
      if (budget.left !== null) budget.left -= 1;
    }
    processed += b.rowCount;
    issued += got;
    log(`  [${LINE_LABEL[line.source]}] 租户 ${t.slug} · 已处理 ${processed}/${total} · 本批补号 ${got}`);
    if (stopped) return { issued, skipped, stopped: true };
  }
  return { issued, skipped, stopped: false };
}

export interface BackfillResult {
  before: TierReport[];
  /** 写完之后再数一遍;只报数时为 null。 */
  after: TierReport[] | null;
  /** 本次调用发号的局数(含并发下被线上同时补上的那几局 —— 以复核为准)。 */
  issued: number;
  /** 源行里找得到、但局内没有下注、按口径不发号的局(三方;正常为 0)。 */
  skipped: number;
  stoppedByMax: boolean;
  /** 复核仍有待补的档(不含因 `--max` 主动停下的情况)。 */
  shortfall: TierReport[];
}

const sumPending = (rs: TierReport[]) => rs.reduce((s, r) => s + r.pending, 0);

export async function runRoundNoBackfill(
  opts: BackfillOptions, log: (s: string) => void = (s) => console.log(s),
): Promise<BackfillResult> {
  const tenants = await prisma.tenant.findMany({
    where: opts.tenantId === null ? {} : { id: opts.tenantId },
    select: { id: true, slug: true },
    orderBy: { slug: 'asc' },
  });
  if (opts.tenantId !== null && tenants.length === 0) {
    throw new Error(`找不到租户 ${opts.tenantId}(--tenant 要的是租户 id)`);
  }

  log(opts.write
    ? '注单号存量回填 · 写库模式(--write)'
    : '注单号存量回填 · 只报数(不写库;确认无误后加 --write 才真写)');
  log(`范围:${opts.tenantId === null ? `全部 ${tenants.length} 个租户` : `租户 ${opts.tenantId}`} · 每批 ${opts.batch} 行`
    + (opts.max === null ? '' : ` · 最多补 ${opts.max} 个号`));

  const before = await report(tenants, opts.batch, log);
  const pendingBefore = sumPending(before);
  log(`合计待补 ${pendingBefore}`);

  if (!opts.write) {
    log('这是只报数,一个号都没写。确认上面的数没问题,再加 --write 真写。');
    return { before, after: null, issued: 0, skipped: 0, stoppedByMax: false, shortfall: [] };
  }
  if (pendingBefore === 0) {
    log('无需回填(这条命令是幂等的,重复跑没有副作用)。');
    return { before, after: before, issued: 0, skipped: 0, stoppedByMax: false, shortfall: [] };
  }

  const budget: Budget = { left: opts.max };
  let issued = 0;
  let skipped = 0;
  let stoppedByMax = false;
  log('开始补号:');
  outer: for (const t of tenants) {
    const tz = await reportTzOf(t.id);
    for (const line of LINES) {
      const r = await writeTier(line, t, tz, opts.batch, budget, log);
      issued += r.issued;
      skipped += r.skipped;
      if (r.stopped) { stoppedByMax = true; break outer; }
    }
  }

  // ── 复核:**不许「跑完了」就当成「补齐了」** ────────────────────────────────
  // 逐个补号的循环里任何一处静默失败都会留下没号的局,而命令照样正常结束。回头再数一遍。
  log('复核(写完再数一遍):');
  const after = await report(tenants, opts.batch, log);
  const left = sumPending(after);
  const shortfall = stoppedByMax ? [] : after.filter((r) => r.pending > 0);
  if (stoppedByMax) {
    log(`按 --max ${opts.max} 中止:本次补了 ${issued} 个号,仍待补 ${left}。再跑一次会从头扫、只补剩下的。`);
  } else if (shortfall.length > 0) {
    log(`❌ 复核没过:仍有 ${left} 局没号 —— ${shortfall.map((r) => `${r.slug} · ${LINE_LABEL[r.source]} ${r.pending}`).join(';')}`);
  } else {
    log(`✅ 复核:三条线待补全部为 0(本次补了 ${issued} 个号${skipped ? `,${skipped} 局局内无下注按口径不发` : ''})`);
  }
  return { before, after, issued, skipped, stoppedByMax, shortfall };
}

async function main(): Promise<void> {
  const res = await runRoundNoBackfill(parseBackfillArgs(process.argv.slice(2)));
  if (res.shortfall.length > 0) process.exitCode = 1;
}

/** 被 `tsx scripts/roundno-backfill.ts` 直接跑时才执行;被测试 import 时不执行。 */
function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main()
    .catch((e) => { console.error('❌ 注单号回填失败:', e); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
