#!/usr/bin/env bash
# T11 证伪:每一份各自 cp 新备份 → 改一处 → 跑守卫 → 用备份恢复 → cmp 确认逐字节还原。
# 恢复命令里不出现 git(纪律 ②⁵);备份每份新做、用完即删,不跨证伪复用。照 T10 那份复制。
# 用法(仓库根目录):bash docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t11/t11-falsify.sh <编号>
set -u
V="docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t11"
M="python3 ${V}/t11-mutate.py"
unit() { node scripts/heavy-gate.mjs 单测证伪 -- node_modules/.bin/tsx --test "$@"; }

run() { # $1 编号 $2 文件 $3 old $4 new $5… 判据命令
  local id="$1" file="$2" old="$3" new="$4"; shift 4
  local log="${V}/证伪-${id}.log" bak="${file}.t11bak-${id}"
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

T=test/tenantCronVisibility.test.ts
UI=src/app/admin/services/ServicesClient.tsx
case "${1:-}" in
  # 页头改回读 d?.selfHosted(T10 原样)
  F1) run F1 "${UI}" \
        $'            : audience === \'instance\'\n              ? "本实例常驻服务' \
        $'            : d?.selfHosted\n              ? "本实例常驻服务' \
        unit "${T}" ;;
  # 租户侧 page 不传读者
  F2) run F2 src/app/admin/services/page.tsx \
        "<ServicesClient audience={isInstanceMode() ? 'instance' : 'central'} />" \
        '<ServicesClient />' \
        unit "${T}" ;;
  # 平台侧 page 不传读者
  F3) run F3 src/app/platform/services/page.tsx \
        '<ServicesClient audience="platform" />' \
        '<ServicesClient />' \
        unit "${T}" ;;
  # 横幅条件改回读 d.scope / d.selfHosted(页头读 prop、卡片读 d = 两套判定并存)
  F4) run F4 "${UI}" \
        "{audience !== 'central' && (d.cron ?? []).length > 0" \
        "{(d.scope === 'platform' || d.selfHosted) && (d.cron ?? []).length > 0" \
        unit "${T}" ;;
  *) echo '用法:t11-falsify.sh F1|F2|F3|F4'; exit 64 ;;
esac
