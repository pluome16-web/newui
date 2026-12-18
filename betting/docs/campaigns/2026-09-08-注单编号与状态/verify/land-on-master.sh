#!/usr/bin/env bash
# 把本战役的文档提交按守卫合进本地 master(裁决 D-117 授权的范围)。教训 L-67 第二次出现后升级出来的机器判据:
# 路径一律用 -z 取(不转义)、自带正向探针、只放行授权范围内的路径、master 被推进时重合并并只重跑文档类检查。
#
# 用法:bash land-on-master.sh <要合的提交> <预期带进 master 的文件数> <合并提交信息>
# 退出码:0 已合 · 1 环境错 · 2 冲突 · 3 文件数或范围不符 · 4 检查红 · 5 master 连续被推进、放弃 · 6 与主树在途文件有交集 · 7 index.lock 一直不释放
# L-77(2026-09-10):快进失败时必须打出 git 原话,并先等锁 —— 第一版把原话写进临时日志、退出时连日志一起删,4 次失败原因全丢。
# L-83(2026-09-10):测试红了先问「是不是本次合入造成的」—— 在纯 master 上跑同一组检查,红的条目按测试名逐条都已在 master 上红着
#   才放行(别的会话留下的红不该挡住一份纯文档落地);多出一条就拦。typecheck 不放宽。
# L-84(2026-09-10):**测试名是分类,不是身份** —— 同一条测试在 master 上本来就红,本次合入可以在它下面再添一处违规
#   (实撞:T12 派单存档新添了一处已退役机制的名字,被按名放行,成了 master 上唯一的红)。所以还要比报错内容:
#   红块里的报错行(去掉耗时 / 调用栈 / 汇总行)逐行不许比纯 master 多出一行。
set -u
M=/Users/luckin/Documents/AI/betting-saas
TIP="$1"; WANT="$2"; MSG="$3"
ALLOW_RE='^(docs/campaigns/2026-09-08-注单编号与状态/|docs/prd/2026-09-08-round-number-and-status\.md$|docs/CHANGELOG\.md$)'
DOC_TESTS="test/campaignLedger.test.ts test/taskSpecCriteria.test.ts test/docFacts.test.ts test/retiredMechanisms.test.ts test/docsTooling.test.ts"
# 取真实路径:macOS 的 TMPDIR 以「/」结尾(拼出「T//land…」)且在 /var 软链下,而 node 打印的堆栈是 /private/var/…T/land… —— 不归一的话 red_detail 里的路径替换匹配不上
W=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/land.XXXXXX")" && pwd -P); R="$W/wt"
GD=$(git -C "$M" rev-parse --absolute-git-dir)
# 等主仓的 index.lock 消失(别的会话提交时会短暂占着它)。只等,不删 —— 手删别人正在用的锁会弄坏它的提交。
wait_lock() { local i; for i in $(seq 1 20); do [ -e "$GD/index.lock" ] || return 0; perl -e 'select(undef,undef,undef,0.5)'; done; echo "✗ 等了 10 秒 index.lock 还在,不手删"; return 1; }
cleanup() { cd "$M" 2>/dev/null; git -C "$M" worktree remove --force "$R" >/dev/null 2>&1; git -C "$M" worktree remove --force "$W/base" >/dev/null 2>&1; git -C "$M" worktree prune; rm -rf "$W"; }
trap cleanup EXIT

merge_on() {  # $1 = 基点;在 $R 里把 TIP 合到基点上,产出 NEW
  git -C "$R" checkout -q --detach "$1" || return 1
  git -C "$R" merge --no-ff --no-commit "$TIP" >"$W/merge.log" 2>&1
  if [ -n "$(git -C "$R" diff --name-only --diff-filter=U)" ]; then
    echo "✗ 冲突:"; git -C "$R" diff --name-only --diff-filter=U; tail -5 "$W/merge.log"; git -C "$R" merge --abort; return 2
  fi
  git -C "$R" commit -q -m "$MSG" || { echo "✗ 合并提交失败(可能已无改动)"; return 3; }
  NEW=$(git -C "$R" rev-parse HEAD)
  git -C "$R" diff --name-only -z "$1" "$NEW" | tr '\0' '\n' | grep -v '^$' > "$W/files.txt"
  local n out ts
  n=$(grep -c . "$W/files.txt"); out=$(grep -Evc "$ALLOW_RE" "$W/files.txt"); ts=$(grep -Ec '\.tsx?$' "$W/files.txt")
  echo "基点 $(git -C "$R" rev-parse --short "$1") → 合并提交 $(git -C "$R" rev-parse --short "$NEW") · $n 个文件(预期 $WANT)· 授权范围外 $out 个 · 含 .ts $ts 个"
  sed 's/^/     /' "$W/files.txt"
  [ "$n" = "$WANT" ] && [ "$out" = "0" ] || { echo "✗ 文件数或范围不符"; return 3; }
  HAS_TS=$ts; return 0
}
red_names() { grep -a '^not ok' "$1" | sed -E 's/^not ok [0-9]+ - //' | sort -u; }
red_detail() {  # 顶层红块里的报错行,去掉会随运行变化的部分
  # 合并树($R)与对照树($W/base)是两个目录:堆栈行里的绝对路径必然不同,不归一的话同一处违规会被当成「多出来的报错」(2026-09-11 实撞)
  awk '/^not ok /{f=1;next} /^(ok |not ok |# Subtest|# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms))/{f=0} f' "$1" \
    | grep -avE 'duration_ms|^[[:space:]]+at |file://|\(node:|location:' \
    | sed -e "s#${R}/#<树>/#g" -e "s#${W}/base/#<树>/#g" -e "s#/private<树>#<树>#g" \
    | sed -E 's/[[:space:]]+$//' | grep -v '^$' | sort -u; }
# $1 = 合并树上那组检查的输出 · $2 = full | docs · $3 = 文档类测试清单。红集合 ⊆ 纯 master 上同一组检查的红集合 → 0。
tolerate() {
  local B="$W/base" extra
  if [ ! -d "$B" ]; then git -C "$M" worktree add --detach "$B" "$BASE" >/dev/null 2>&1 && ln -s "$M/node_modules" "$B/node_modules" || { echo "  ↳ 建不出纯 master 的对照工作区,不放行"; return 1; }; fi
  git -C "$B" checkout -q --detach "$BASE" || return 1
  if [ "$2" = full ]; then (cd "$B" && npm test >"$W/btest.txt" 2>&1); else (cd "$B" && npx tsx --test $3 >"$W/btest.txt" 2>&1); fi
  red_names "$1" > "$W/mine.names"; red_names "$W/btest.txt" > "$W/base.names"
  [ -s "$W/mine.names" ] || { echo "  ↳ 失败了却数不出红的测试名(可能是加载期崩溃),不放行"; return 1; }
  extra=$(comm -23 "$W/mine.names" "$W/base.names" | grep -c . || true)
  if [ "$extra" = 0 ]; then
    red_detail "$1" > "$W/mine.detail"; red_detail "$W/btest.txt" > "$W/base.detail"
    local dx; dx=$(comm -23 "$W/mine.detail" "$W/base.detail" | grep -c . || true)
    if [ "$dx" != 0 ]; then
      echo "  ↳ 红的测试名都在 master 上,但报错内容多出 $dx 行 —— 同一条测试红,不等于同一处违规(L-84),不放行:"
      comm -23 "$W/mine.detail" "$W/base.detail" | head -8 | sed 's/^/     + /'; return 1
    fi
    echo "  ↳ 红的 $(grep -c . "$W/mine.names") 条在纯 master($(git -C "$M" rev-parse --short "$BASE"))上逐名同样红 —— 不是本次合入造成的,放行(L-83):"
    sed 's/^/     · /' "$W/mine.names"; return 0
  fi
  echo "  ↳ 本次合入多出 $extra 条红:"; comm -23 "$W/mine.names" "$W/base.names" | sed 's/^/     · /'; return 1
}
checks() {  # $1 = full | docs
  local rc=0 t
  if [ "$1" = full ]; then
    if [ "$HAS_TS" != 0 ]; then (cd "$R" && npx tsc --noEmit >"$W/tc.txt" 2>&1) || { echo "✗ typecheck 红"; tail -5 "$W/tc.txt"; rc=4; }; echo "typecheck 已跑"; fi
    (cd "$R" && npm test >"$W/test.txt" 2>&1) || { echo "✗ npm test 红"; grep '^not ok' "$W/test.txt" | head -5; tolerate "$W/test.txt" full "" || rc=4; }
    echo "npm test:$(grep -E '^# (tests|fail)' "$W/test.txt" | tr '\n' ' ')"
  else
    t=""; for f in $DOC_TESTS; do [ -f "$R/$f" ] && t="$t $f"; done
    (cd "$R" && npx tsx --test $t >"$W/dtest.txt" 2>&1) || { echo "✗ 文档类守卫红"; grep '^not ok' "$W/dtest.txt" | head -5; tolerate "$W/dtest.txt" docs "$t" || rc=4; }
    echo "文档类守卫($t ):$(grep -E '^# (tests|fail)' "$W/dtest.txt" | tr '\n' ' ')"
  fi
  (cd "$R" && npm run docs:check >"$W/dc.txt" 2>&1) || { echo "✗ docs:check 红"; tail -2 "$W/dc.txt"; rc=4; }
  echo "docs:check:$(tail -1 "$W/dc.txt")"
  return $rc
}

BASE=$(git -C "$M" rev-parse master)
git -C "$M" worktree add --detach "$R" "$BASE" >"$W/add.log" 2>&1 || { cat "$W/add.log"; exit 1; }
ln -s "$M/node_modules" "$R/node_modules"
merge_on "$BASE" || exit $?
checks full || exit 4
for try in 1 2 3 4 5; do
  NOW=$(git -C "$M" rev-parse master)
  if [ "$NOW" != "$BASE" ]; then
    echo "master 已被推进到 $(git -C "$M" rev-parse --short "$NOW"),第 $try 次重合并,只重跑文档类检查"
    BASE=$NOW; merge_on "$BASE" || exit $?; checks docs || exit 4
    continue
  fi
  git -C "$M" status --porcelain -z | tr '\0' '\n' | cut -c4- | grep -v '^$' > "$W/inflight.txt"
  head -1 "$W/files.txt" > "$W/probe.txt"
  P=$(grep -Fxf "$W/probe.txt" "$W/files.txt" | wc -l | tr -d ' ')
  HIT=$(grep -Fxf "$W/files.txt" "$W/inflight.txt" | wc -l | tr -d ' ')
  echo "探针:已知路径自匹配 $P(应为 1)· 与主树在途($(grep -c . "$W/inflight.txt") 个)交集 $HIT 个"
  [ "$P" = "1" ] || { echo "✗ 探针失败,守卫不可信"; exit 6; }
  [ "$HIT" = "0" ] || { echo "✗ 有交集:"; grep -Fxf "$W/files.txt" "$W/inflight.txt"; exit 6; }
  wait_lock || exit 7
  git -C "$M" merge --ff-only "$NEW" >"$W/ff.log" 2>&1 || { echo "✗ 快进失败,git 原话:"; tail -5 "$W/ff.log" | sed 's/^/     /'; wait_lock || exit 7; continue; }
  echo "✅ 已合:master=$(git -C "$M" rev-parse --short master) · 含 $(git -C "$M" rev-parse --short "$TIP"): $(git -C "$M" merge-base --is-ancestor "$TIP" master && echo 是 || echo 否) · 远端 origin/master=$(git -C "$M" rev-parse --short origin/master)(未推)"
  exit 0
done
echo "✗ master 连续 5 次在检查期间被推进,放弃"; exit 5
