# F6 · 给 roundNoGen 加 server-only(seed 与回填脚本就用不了它)→ S3 必须红
# 注入后第 1 行:import 'server-only';
not ok 9 - S1–S5 源码守卫:随机源、依赖边界、生成规则只有一处
  error: 'S3 roundNoGen 带上了 server-only —— seed 与回填脚本就用不了它,只能自己再写一份规则'
# tests 9
# pass 8
# fail 1
EXIT=1
