/**
 * 清掉**已删除的旧返佣订阅者** `referral-commission` 留下的待投递行(2026-09-17,全民推广新计佣)。
 * PRD `docs/prd/2026-09-17-referral-turnover-commission.md` §3.3。
 *
 * 为什么要跑:旧的「逐局净亏计佣」订阅者随新规则上线删除。上线前已排队、还没投递的
 * `EventDispatch` 行,投递器会判「订阅者未注册」反复重试直到 `failed` —— 服务状况页的
 * 投递失败计数常亮,真的投递故障被它们埋掉。
 *
 * 这些局都发生在新规则起算之前,按 PO 7A 本来就不计佣,把它们标成 `done` **不丢钱**。
 *
 * ── 三条性质 ──────────────────────────────────────────────────────────────
 * ① 幂等:只动 subscriber = 'referral-commission' 且状态为 pending / processing / failed 的行,可反复跑;
 * ② 只改投递行的状态与 `lastError`,不动事件本身、不动账本;
 * ③ 跑完自己再数一遍,还剩就非零退出。
 *
 * 用法:
 *   npm run referral:retire-dispatch               # 试跑:只报数
 *   npm run referral:retire-dispatch -- --write    # 真标
 * 跑在哪个库由 DATABASE_URL 决定。
 */
import { prisma } from '../src/lib/prisma';
import { RETIRED_REFERRAL_SUBSCRIBER, RETIRED_REFERRAL_DISPATCH_STATUSES } from '../src/lib/oneTimeOpsSpec';

const WRITE = process.argv.slice(2).includes('--write');
const NOTE = '旧逐局返佣已停用(PRD 2026-09-17-referral-turnover-commission):这一局在新规则起算之前,不计佣,标为已处理';

async function count() {
  return prisma.eventDispatch.groupBy({
    by: ['tenantId', 'status'],
    where: { subscriber: RETIRED_REFERRAL_SUBSCRIBER, status: { in: [...RETIRED_REFERRAL_DISPATCH_STATUSES] } },
    _count: { _all: true },
  });
}

async function main() {
  console.log(`模式:${WRITE ? '真标(--write)' : '试跑(只报数)'}`);
  const before = await count();
  const total = before.reduce((n, r) => n + r._count._all, 0);
  for (const r of before) console.log(`  租户 ${r.tenantId} · ${r.status}:${r._count._all} 行`);
  console.log(`旧返佣订阅者待处理的投递行共 ${total} 行`);
  if (!WRITE) {
    console.log(total === 0 ? '无需处理(幂等,重复跑没有副作用)' : '试跑结束,一行都没改。确认无误后加 --write');
    return;
  }
  const res = await prisma.eventDispatch.updateMany({
    where: { subscriber: RETIRED_REFERRAL_SUBSCRIBER, status: { in: [...RETIRED_REFERRAL_DISPATCH_STATUSES] } },
    data: { status: 'done', lastError: NOTE },
  });
  console.log(`已标为已处理:${res.count} 行`);
  // 收尾自检:跑完了 ≠ 清干净了(改到一半被别的进程重新认领的行会漏)。
  const left = (await count()).reduce((n, r) => n + r._count._all, 0);
  if (left > 0) {
    console.error(`还剩 ${left} 行没清掉,再跑一次`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
