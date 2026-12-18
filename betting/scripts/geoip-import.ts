/**
 * 导入 IP → 国家数据集(DB-IP Lite Country, CC BY 4.0)。
 *
 *   npm run geoip:import                     # 从 DB-IP 官网拉当月版本
 *   npm run geoip:import -- ./dbip.csv       # 用本地 CSV(离线环境 / 自托管实例)
 *   npm run geoip:import -- https://…csv.gz  # 指定地址
 *
 * **幂等、可反复跑**:整表替换,不做增量合并 —— 增量合并要处理段的分裂与吞并,
 * 而这份数据一个月才更新一次,重导一次几十秒,复杂度不值得。
 *
 * ⚠️ 自托管实例首次部署必须跑一次,否则归属地对所有玩家恒为空,
 *    而「市场分层」因子会静默不生效(见 geoip.ts 顶部)。部署指南页有这一行的自检。
 */
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { prisma } from '../src/lib/prisma';
import { rangeToKeys } from '../src/lib/geoIpKey';
import { GEOIP_IMPORTED_KEY } from '../src/lib/geoip';

const BATCH = 5000;

function monthlyUrl(now: Date): string {
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `https://download.db-ip.com/free/dbip-country-lite-${ym}.csv.gz`;
}

async function lineSource(src: string) {
  if (!/^https?:\/\//.test(src)) {
    const raw = createReadStream(src);
    return createInterface({ input: src.endsWith('.gz') ? raw.pipe(createGunzip()) : raw, crlfDelay: Infinity });
  }
  const res = await fetch(src);
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}:${src}`);
  if (!res.body) throw new Error('响应无 body');
  const node = Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
  return createInterface({ input: src.endsWith('.gz') ? node.pipe(createGunzip()) : node, crlfDelay: Infinity });
}

async function main() {
  const arg = process.argv[2];
  const src = arg || monthlyUrl(new Date());
  console.log(`[geoip] 数据源:${src}`);
  const t0 = Date.now();

  const rl = await lineSource(src);
  const rows: { family: number; startHex: string; endHex: string; country: string }[] = [];
  let read = 0;
  let skipped = 0;
  let inserted = 0;
  let cleared = false;

  const flush = async () => {
    if (!rows.length) return;
    if (!cleared) {
      // 清表放在**第一批数据就绪之后**:下载失败时不会留下一张空表
      // (空表 = 归属地全空 = 功能静默失效,比保留旧数据糟得多)。
      await prisma.geoIpRange.deleteMany({});
      cleared = true;
    }
    await prisma.geoIpRange.createMany({ data: rows.splice(0, rows.length) });
    inserted += BATCH;
  };

  for await (const line of rl) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    read += 1;
    const [start, end, cc] = t.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
    const keys = start && end ? rangeToKeys(start, end) : null;
    const country = (cc ?? '').toUpperCase();
    if (!keys || !/^[A-Z]{2}$/.test(country)) { skipped += 1; continue; }
    rows.push({ family: keys.family, startHex: keys.startHex, endHex: keys.endHex, country });
    if (rows.length >= BATCH) await flush();
  }
  await flush();

  const total = await prisma.geoIpRange.count();
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[geoip] 读 ${read} 行,跳过 ${skipped} 行(非法/跨族),入库 ${total} 行,耗时 ${secs}s`);
  if (total === 0) throw new Error('入库 0 行 —— 数据源格式不对?没有替换原有数据。');

  // 导入时间记在 SystemState 一行里,**不给 70 万行各加一个时间戳**(整表替换,时间戳全一样)。
  // 为什么必须记:IP 段会被重新分配,一份两年前的数据集会**静默错判** ——
  // 而错判和"没数据"不一样:后者页面上看得出来,前者看不出来。
  await prisma.systemState.upsert({
    where: { key: GEOIP_IMPORTED_KEY },
    update: { value: JSON.stringify({ at: new Date().toISOString(), rows: total, src }) },
    create: { key: GEOIP_IMPORTED_KEY, value: JSON.stringify({ at: new Date().toISOString(), rows: total, src }) },
  });
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error('[geoip] 导入失败:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(1);
});
