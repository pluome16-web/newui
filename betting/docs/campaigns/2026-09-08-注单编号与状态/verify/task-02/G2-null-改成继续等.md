# G2 · 把「预定结算时刻缺失 → 不再等」改成「缺失 → 继续等」
#      → D-77 ③ 必须红(对方漏发字段的那批输局会永久停在待结算)
# 注入后:183:  return i.roundSettleTime === null || i.now < i.roundSettleTime;
not ok 26 - D-77 ③ cryptogame · 预定结算时刻缺失(null)→ 不再等
# tests 31
# pass 30
# fail 1
EXIT=1
