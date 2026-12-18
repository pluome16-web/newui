#!/usr/bin/env bash
# TRM 核对:清单 17 项是否都已落进 docs/roadmap.md。
# 用法:bash <本文件> [被核对的文件,缺省 docs/roadmap.md]
# 两道检查:
#   ① 每项的关键词在被核对文件里至少命中一次;缺哪项就点名哪项,并以非 0 退出。
#   ② 每个关键词在「改前版本」里命中 0 次(否则它可能命中的是旧行,删掉我新增的行也发现不了)。
#      改前版本 = 本单开工基点提交里的 docs/roadmap.md。
set -u
FILE="${1:-docs/roadmap.md}"
BASE_REV="1b34def06520df767ab2df4e0f6d696a7012151d"

ITEMS=(
  "1|平台对某租户做的动作(T34)|原 T34"
  "2|审计库层只追加(决定 20)|数据库层「只追加」"
  "3|开通租户向导明问审批闸默认|开通租户时明问一次"
  "4|黑名单扩到玩家/付款账户/设备/IP 段|黑名单扩到玩家"
  "5|T36 明确不做项|操作员账号安全:战役明确不做"
  "6|风控超时催办|风控案件超时催办"
  "7|审批总开关打开时各类人数 0(挂起待决)|审批总开关一打开"
  "8|告警页用户列长用户名折行(挂起待决)|长用户名折行导致行高不齐"
  "9|行为埋点 E2E 偶发红(L-155)|行为埋点端到端测试偶发红"
  "10|放松管控登记表未覆盖的配置|登记表没覆盖到的配置"
  "11|出款密钥长度校验抛裸 Error|出款密钥长度校验仍抛裸"
  "12|公告标题/正文无编辑界面|公告的标题与正文"
  "13|Notification.audience 注释陈旧 / 旧列|Notification.audience"
  "14|资金入口登记表缺口|资金入口登记表里仍标着"
  "15|租户隔离扫描守卫盲区|只带玩家 id"
  "16|操作员页 3 个平铺操作|3 个平铺操作"
  "17|建单入口缺省不传租户整组闸跳过|缺省不传租户时"
)

BASE_TMP="$(mktemp)"
git show "${BASE_REV}:docs/roadmap.md" > "$BASE_TMP" 2>/dev/null || { echo "取不到基点版本 ${BASE_REV}"; exit 2; }

missing=0
tainted=0
for entry in "${ITEMS[@]}"; do
  n="${entry%%|*}"
  rest="${entry#*|}"
  label="${rest%%|*}"
  kw="${rest#*|}"
  hit="$(grep -c -F -- "$kw" "$FILE")"
  old="$(grep -c -F -- "$kw" "$BASE_TMP")"
  if [ "$hit" -lt 1 ]; then
    echo "MISSING 第 ${n} 项 · ${label}   (关键词「${kw}」在 ${FILE} 里命中 0 次)"
    missing=$((missing + 1))
  else
    echo "ok      第 ${n} 项 · ${label}   命中 ${hit} 行"
  fi
  if [ "$old" -ne 0 ]; then
    echo "TAINTED 第 ${n} 项:关键词「${kw}」在改前版本里已命中 ${old} 行,这个关键词分不清新旧"
    tainted=$((tainted + 1))
  fi
done
rm -f "$BASE_TMP"

if [ "$missing" -ne 0 ] || [ "$tainted" -ne 0 ]; then
  echo "结果:缺 ${missing} 项 / 关键词失效 ${tainted} 项"
  exit 1
fi
echo "结果:17 项全部命中,且关键词都只命中新增行"
exit 0
