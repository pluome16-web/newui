#!/usr/bin/env bash
# 共用证伪脚本(教训 L-82 / L-85 的机器判据 —— 同一形态第五次之后升级出来的)。
#
# 本战役里我自己做证伪栽过五次,形态都是「检查本身没被证明是对的」:
#   ① 注入没发生(找不到锚 / 签名不对)却照样打出「证伪 EXIT=0」;
#   ② 删豁免只删了半个对象 → 文件加载就崩,红了但不是因为被拆的那一项;
#   ③ 按关键词子串判「红得对不对」(「查号次数」里也有「号」)→ 红错了地方照样放行;
#   ④ 恢复没挂在 trap 上,脚本中途退出时被改的文件没还原;
#   ⑤ 变量紧挨中文 / 冒号,shell 把字节读进变量名。
# 这个脚本把它们变成**硬检查**,不再靠每次手写:
#   · OLD 片段在文件里必须**恰好出现一次**(不猜着改),替换后 `cmp` 必须不同(注入真的发生了);
#   · 命令必须失败,且**失败行里必须有一行逐字包含预期断言名**(失败行 = `^not ok` / `^✗` / `^❌` 开头);
#   · 失败行里不许出现「整个测试文件没加载起来」(`not ok N - test/<file>` 形态);
#   · 恢复只用 `cp` 备份、挂在 trap 上、恢复后 `cmp` 必须一致;恢复路径里没有 git。
#
# 用法:bash falsify.sh <被改文件> <OLD 片段文件> <NEW 片段文件> <预期断言名> -- <命令…>
#   片段放文件里传,避免多行 / 引号 / 中文在命令行上被 shell 改写;命令在当前目录执行。
# 退出码:0 证伪达标 · 1 不达标(说明写在最后一行)· 2 用法 / 环境错
set -uo pipefail

[ "$#" -ge 6 ] || { echo "用法:bash falsify.sh <被改文件> <OLD 片段文件> <NEW 片段文件> <预期断言名> -- <命令…>"; exit 2; }
TARGET="$1"; OLDF="$2"; NEWF="$3"; EXPECT="$4"; shift 4
[ "$1" = "--" ] || { echo "第 5 个参数必须是 --"; exit 2; }
shift
[ -f "${TARGET}" ] && [ -f "${OLDF}" ] && [ -f "${NEWF}" ] || { echo "被改文件或片段文件不存在"; exit 2; }
[ -n "${EXPECT}" ] || { echo "预期断言名不能为空(空串会让任何失败都算数)"; exit 2; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/falsify.XXXXXX")
BAK="${WORK}/backup"; OUT="${WORK}/out.txt"
cp "${TARGET}" "${BAK}"
restore() {
  cp "${BAK}" "${TARGET}"
  if cmp -s "${BAK}" "${TARGET}"; then echo "恢复:已用备份还原,cmp 一致"; else echo "⚠ 恢复后 cmp 不一致 —— 手动核 ${TARGET}"; fi
  rm -rf "${WORK}"
}
trap restore EXIT

python3 - "${TARGET}" "${OLDF}" "${NEWF}" <<'PY'
import sys
target, oldf, newf = sys.argv[1:4]
s = open(target, encoding='utf-8').read()
old = open(oldf, encoding='utf-8').read()
new = open(newf, encoding='utf-8').read()
n = s.count(old)
if n != 1:
    print(f'✗ OLD 片段在文件里出现 {n} 次(必须恰好 1 次,不猜着改)'); sys.exit(3)
open(target, 'w', encoding='utf-8').write(s.replace(old, new, 1))
PY
PYRC=$?
[ "${PYRC}" = 0 ] || { echo "判定:不达标 —— 注入没发生"; exit 1; }
cmp -s "${BAK}" "${TARGET}" && { echo "判定:不达标 —— 替换后文件没变(OLD 与 NEW 相同?)"; exit 1; }
echo "注入:已发生(cmp 不同)"

"$@" > "${OUT}" 2>&1
RC=$?
echo "命令退出码:${RC}"
FAILS=$(grep -aE '^[[:space:]]*(not ok|✗|❌)' "${OUT}" || true)
echo "失败行(前 6 条):"; printf '%s\n' "${FAILS}" | head -6 | cut -c1-200 | sed 's/^/  /'

[ "${RC}" != 0 ] || { echo "判定:不达标 —— 命令没失败,守卫没拦住被拆的那一项"; exit 1; }
if printf '%s\n' "${FAILS}" | grep -aqE '^[[:space:]]*not ok [0-9]+ - [^ ]*test/[^ ]+\.test\.ts[[:space:]]*$'; then
  echo "判定:不达标 —— 有测试文件整个没加载起来(红的是语法 / 加载,不是被拆的那一项)"; exit 1
fi
if printf '%s\n' "${FAILS}" | grep -aqF -- "${EXPECT}"; then
  echo "判定:达标 —— 失败行里逐字出现了预期断言名「${EXPECT}」"; exit 0
fi
echo "判定:不达标 —— 失败行里没有预期断言名「${EXPECT}」(红在了别处)"; exit 1
