# F7 · 把 roundNoFrom 的 TypeError 改回裸 Error
#      → ① 本单 B5 的类型断言必须红 ② 另一战役(D-60)的裸抛错基线锁也必须红
# 注入后:95:    throw new Error(
--- ① 本单 ---
not ok 4 - B5 siteDay 形态不对必须抛错,不许兜底成某个默认日期
  error: '抛的不是 TypeError'
# tests 9
# pass 8
# fail 1
--- ② 裸抛错基线锁(D-60)---
not ok 2 - 裸抛错基线锁 ② 总数必须等于冻结基线(棘轮:涨了红,降了也红)
not ok 3 - 裸抛错基线锁 ③ 逐文件必须等于冻结值(棘轮 · 含新文件与清空的文件)
not ok 4 - 裸抛错基线锁 ④ 中文消息数必须等于冻结基线(棘轮)
# tests 5
# pass 2
# fail 3
EXIT=1
