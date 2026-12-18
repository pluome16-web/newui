#!/bin/bash
# T09 证伪:bash t09-falsify.sh <T09-Fn> <被改文件相对路径> <留档名>
# 备份与破坏写在同一步;恢复只用这份新备份(命令里不出现 git);恢复后 cmp;备份放本 worktree 的 .t09-tmp/,用完即删。
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
WT="$(cd "$HERE/../../../../.." && pwd)"
case "$WT" in */agent-aa51b62dd858839e4) ;; *) echo "不在 T09 的 worktree 里:$WT"; exit 9 ;; esac
ID="$1"; FILE="$2"; LOGNAME="$3"
LOG="${HERE}/${LOGNAME}.log"
mkdir -p "${WT}/.t09-tmp"
BAK="${WT}/.t09-tmp/${ID}-$(date +%s).bak"
cd "$WT" || exit 9
rm -f "$LOG"
cp "$FILE" "$BAK" && python3 "${HERE}/t09-mutate.py" "$ID" || { echo "${ID}: 备份或破坏失败"; exit 9; }
{
  echo "=== ${ID}:$(date '+%F %T') · worktree ${WT} · 被改文件 ${FILE}"
  echo "--- 破坏 diff(新备份 vs 破坏态)"
  diff "$BAK" "$FILE"
  echo "--- 跑 test/lotteryHedgeAlert.test.ts"
} > "$LOG" 2>&1
PATH="${WT}/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs "单测-${ID}" -- tsx --test test/lotteryHedgeAlert.test.ts >> "$LOG" 2>&1
echo "EXIT=$?" >> "$LOG"
cp "$BAK" "$FILE"
if cmp -s "$FILE" "$BAK"; then echo "${ID}: 已按新备份恢复,cmp 一致"; else echo "${ID}: 恢复后 cmp 不一致!"; exit 8; fi
rm -f "$BAK"
grep -nE "^not ok|# pass|# fail|EXIT=" "$LOG"
