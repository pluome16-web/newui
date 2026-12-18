#!/usr/bin/env bash
# T10 证伪:每一份各自 cp 新备份 → 改一处 → 跑它该红的那条判据 → 用备份恢复 → cmp 确认逐字节还原。
# 恢复命令里不出现 git(纪律 ②⁵);备份每份新做、用完即删,不跨证伪复用。
# 用法(仓库根目录):bash docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/t10-falsify.sh <编号>
set -u
V="docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10"
M="python3 ${V}/t10-mutate.py"
unit() { node scripts/heavy-gate.mjs 单测证伪 -- node_modules/.bin/tsx --test "$@"; }

run() { # $1 编号 $2 文件 $3 old $4 new $5… 判据命令
  local id="$1" file="$2" old="$3" new="$4"; shift 4
  local log="${V}/证伪-${id}.log" bak="${file}.t10bak-${id}"
  rm -f "${log}"
  cp "${file}" "${bak}" || exit 2
  { echo "== 证伪 ${id}:${file}"; echo "-- 改前:${old}"; echo "-- 改后:${new}"; } > "${log}"
  ${M} "${file}" "${old}" "${new}" >> "${log}" 2>&1 || { cp "${bak}" "${file}"; rm -f "${bak}"; echo "改写失败,见 ${log}"; exit 2; }
  "$@" >> "${log}" 2>&1
  local code=$?
  cp "${bak}" "${file}"
  if cmp -s "${bak}" "${file}"; then echo "-- 恢复:cmp 逐字节一致" >> "${log}"; else echo "-- 恢复:cmp 不一致!" >> "${log}"; fi
  rm -f "${bak}"
  echo "EXIT=${code}" >> "${log}"
  echo "证伪 ${id}:EXIT=${code}(${log})"
}

case "${1:-}" in
  F1) run F1 src/lib/serviceHealth.ts \
        '  return [await tenantLotteryCronRow(tenant)];' \
        '  return cronHealth();' \
        unit test/tenantCronVisibility.test.ts ;;
  F2) run F2 src/lib/serviceHealth.ts \
        "prisma.lotteryDraw.count({ where: { tenantId, status: 'CLOSED'," \
        "prisma.lotteryDraw.count({ where: { status: 'CLOSED'," \
        env T10_MODE=central node "${V}/t10-run.mjs" node_modules/.bin/tsx "${V}/t10-isolation.ts" ;;
  F3) run F3 src/lib/cronDegradedOwner.ts \
        "    if (o.owner === 'platform') return '【运维处理】';" \
        "    if (o.owner === 'platform') return '【平台处理】';" \
        unit test/cronDegradedOwner.test.ts ;;
  F4) run F4 src/lib/cronDegraded.ts \
        "    const tenantFacing = reader === 'instance';" \
        "    const tenantFacing = true;" \
        unit test/tenantCronVisibility.test.ts ;;
  F5a) run F5a src/lib/tenantCronSpec.ts \
        '「服务状况」页的「六合彩封盘与开奖」那一行会亮黄并说明是卡住还是积压;结算由本实例的 worker 进程运行,一直没动时请排查 worker 进程' \
        '平台侧会收到告警;如果一直没动,请联系平台运维跟进' \
        unit test/lotteryVoidRequest.test.ts ;;
  F5b) run F5b src/lib/tenantCronSpec.ts \
        '本租户「服务状况」页的「六合彩封盘与开奖」那一行会亮黄并说明是卡住还是积压;持续超过' \
        '平台侧会收到告警;持续超过' \
        unit test/lotteryVoidRequest.test.ts ;;
  F6) run F6 src/lib/cronSpec.ts \
        "      status: 'down', running: false, ok: true, degraded: null, lastRunAt," \
        "      status: 'down', running: false, ok: true, degraded, lastRunAt," \
        unit test/tenantCronVisibility.test.ts ;;
  F7) run F7 src/lib/serviceHealth.ts \
        "    tenantLotteryStaleCounts(tenant.id, now).catch(() => null)," \
        "    tenantLotteryStaleCounts(tenant.id, now).catch(() => ({ staleClosed: 0, staleEntered: 0, staleSettling: 0 }))," \
        unit test/tenantCronVisibility.test.ts ;;
  *) echo '用法:t10-falsify.sh F1|F2|F3|F4|F5a|F5b|F6|F7'; exit 64 ;;
esac
