# G5 · hasClosing 的 NOT IN 写成 IN → ⑧ SQL/JS 等价性守卫必须红
#      (COMPLETE 不在登记表里,写成 IN 之后已完结的局会永远显示「待结算」)
# Subtest: ① 作废与退款**排在赢输前面** —— 全额退款的局 payout == bet,按赢输判会说成「平局」
ok 2 - ① 作废与退款**排在赢输前面** —— 全额退款的局 payout == bet,按赢输判会说成「平局」
# Subtest: ① 状态键各自只属于一种来源 —— 自研没有退款态,三方没有作废态
ok 3 - ① 状态键各自只属于一种来源 —— 自研没有退款态,三方没有作废态
not ok 23 - ⑧ SQL 侧与 JS 侧对「还在等吗」用的是同两份名单,且都写成 NOT IN
  error: 'hasClosing 写成了 IN —— 已完结的局会永远显示待结算'
        /** 对方下发的预定结算时刻,同一局取最晚 —— 与 `foldPendingRounds` 同一条口径。 */
# tests 23
EXIT=1
