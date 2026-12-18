#!/bin/bash
# 验收会话证伪外壳:review-falsify.sh <证伪名> <被改文件> <旧串文件> <新串文件> <命中数> <命令...>
# 每次各自 cp 一份新备份(不跨证伪复用)→ 改 → 跑 → 用备份恢复(不用 git)→ cmp 回读确认恢复。
NAME="$1"; FILE="$2"; OLD="$3"; NEW="$4"; N="$5"; shift 5
EV=docs/reviews/evidence-2026-09-18-六合彩结算吞吐
BAK="review-tmp/review-bak-${NAME}"
LOG="${EV}/falsify-${NAME}.log"
cp "$FILE" "$BAK" || exit 9
{
  echo "=== 证伪 ${NAME} · 文件 ${FILE} · $(date '+%F %T')"
  python3 review-tmp/review-mutate.py "$FILE" "$OLD" "$NEW" "$N" || { cp "$BAK" "$FILE"; echo "改动未生效,已恢复"; exit 8; }
  echo "--- 破坏 diff"; diff "$BAK" "$FILE"
  echo "--- 运行:$*"
  "$@"
  echo "EXIT=$?"
} > "$LOG" 2>&1
cp "$BAK" "$FILE"
if cmp -s "$BAK" "$FILE"; then echo "恢复确认:与备份逐字节相同" >> "$LOG"; rm "$BAK"; else echo "!!! 恢复失败" >> "$LOG"; fi
tail -12 "$LOG"
