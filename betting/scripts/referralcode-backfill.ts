/**
 * 把**存量玩家**的推广码换成新格式(2026-09-11,PO 拍板「存量全部换成 10 位」)。
 *
 * 新格式:10 位数字 + 大写字母、去掉 0/O/1/I、每个码同时含数字与字母(口径见 `referralCodeSpec.ts`)。
 * 旧格式是注册时数据库默认给的 25 位小写随机串。
 *
 * ⚠️ **换完之后,已经发出去的旧推广链接全部失效**(点进来绑不上上级)—— PO 知情拍板。
 * 所以默认只试跑、只报数,加 `--write` 才真换。
 *
 * ── 三条性质,照着它判断能不能重跑 ────────────────────────────────────────
 * ① **幂等**:已是新格式的跳过,可以反复跑。漏跑的补救就是再跑一次;
 * ② **不跑也会慢慢自愈**:玩家打开推广页时,接口会把他的旧码就地换掉(与本脚本同一个函数)。
 *    本脚本的作用是「一次换齐」—— 不跑的话,没打开过推广页的推广人一直顶着旧码,
 *    他分发出去的旧链接一直能用,直到他某天打开推广页那一刻突然失效;
 * ③ **逐个换、撞码自动重试、条件更新**(`ensureReferralCode`),与推广页懒更新共用同一套逻辑。
 *
 * 用法:
 *   npm run referralcode:backfill                    # 试跑:只报数,一个码都不换
 *   npm run referralcode:backfill -- --write         # 真换
 *   npm run referralcode:backfill -- --tenant <租户id> [--write]   # 只跑一个租户
 * 跑在哪个库由 DATABASE_URL 决定。
 */
import { prisma } from '../src/lib/prisma';
import { ensureReferralCode } from '../src/lib/referralCode';
import { isValidReferralCode } from '../src/lib/referralCodeSpec';

const argv = process.argv.slice(2);
const WRITE = argv.includes('--write');
const tIdx = argv.indexOf('--tenant');
const TENANT = tIdx >= 0 ? argv[tIdx + 1] : null;
const BATCH = 500;

/** 游标分批扫一遍(按 id 升序),每批交给 `visit`。 */
async function scan(visit: (rows: { id: string; username: string; referralCode: string }[]) => Promise<void>) {
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.user.findMany({
      where: TENANT ? { tenantId: TENANT } : {},
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, username: true, referralCode: true },
    });
    if (rows.length === 0) return;
    await visit(rows);
    cursor = rows[rows.length - 1].id;
  }
}

async function main() {
  if (tIdx >= 0 && !TENANT) throw new Error('--tenant 后面要跟租户 id');
  console.log(`范围:${TENANT ? `租户 ${TENANT}` : '全部租户'} · 模式:${WRITE ? '真换(--write)' : '试跑(只报数)'}`);

  let total = 0;
  let pending = 0;
  let changed = 0;
  await scan(async (rows) => {
    for (const u of rows) {
      total++;
      if (isValidReferralCode(u.referralCode)) continue;
      pending++;
      if (!WRITE) {
        if (pending <= 5) console.log(`  待换 ${u.username}: ${u.referralCode}`);
        continue;
      }
      const code = await ensureReferralCode(u.id);
      changed++;
      if (changed <= 5 || changed % 500 === 0) console.log(`  ${u.username}: ${u.referralCode} → ${code}`);
    }
  });
  console.log(`玩家共 ${total} 人,其中 ${pending} 人的推广码是旧格式`);

  if (!WRITE) {
    console.log(pending === 0
      ? '无需换码(这条命令是幂等的,重复跑没有副作用)'
      : '试跑结束,一个码都没换。确认无误后加 --write 真换(旧推广链接会随之失效)');
    return;
  }

  // ── 收尾自检:**不许「跑完了」就当成「换齐了」** ──────────────────────
  // 逐个换的循环里任何一次静默失败都会留下旧码,而脚本照样正常退出。回头再数一遍。
  let stillOld = 0;
  await scan(async (rows) => { stillOld += rows.filter((u) => !isValidReferralCode(u.referralCode)).length; });
  console.log(`复核:换了 ${changed} 个 · 仍是旧格式 ${stillOld}`);
  if (stillOld > 0) throw new Error('换码未达成:仍有旧格式的推广码(再跑一次;这条命令是幂等的)');
  console.log('✅ 范围内全部推广码都是新格式');
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
