# F1 · 把 roundNoGen 的 crypto.randomBytes 换成 Math.random → S1/S2 必须红
# 注入后:25:  return Math.random();
# Subtest: S1–S5 源码守卫:随机源、依赖边界、生成规则只有一处
not ok 9 - S1–S5 源码守卫:随机源、依赖边界、生成规则只有一处
  error: 'S1 没用加密级随机源'
# tests 9
# pass 8
# fail 1
EXIT=1
