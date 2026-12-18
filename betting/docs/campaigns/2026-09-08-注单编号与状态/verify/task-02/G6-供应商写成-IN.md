# G6 · pendingExpr 的供应商 NOT IN 写成 IN → ⑧ 必须红(未登记的第三家判定与 capsOf 回落档相反)
# Subtest: ① 作废与退款**排在赢输前面** —— 全额退款的局 payout == bet,按赢输判会说成「平局」
ok 2 - ① 作废与退款**排在赢输前面** —— 全额退款的局 payout == bet,按赢输判会说成「平局」
# Subtest: ① 状态键各自只属于一种来源 —— 自研没有退款态,三方没有作废态
ok 3 - ① 状态键各自只属于一种来源 —— 自研没有退款态,三方没有作废态
not ok 23 - ⑧ SQL 侧与 JS 侧对「还在等吗」用的是同两份名单,且都写成 NOT IN
  error: 'pendingExpr 写成了 IN —— 未登记的第三家会判反'
# tests 23
# pass 22
EXIT=1
