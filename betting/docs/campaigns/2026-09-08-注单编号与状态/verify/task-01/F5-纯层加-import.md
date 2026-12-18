# F5 · 给 roundNoSpec 加一条 import(破坏「纯层零依赖」)→ S4 必须红
# 注入后第 1 行:import { siteDate } from './siteTime';
not ok 9 - S1–S5 源码守卫:随机源、依赖边界、生成规则只有一处
  error: 'S4 口径层出现了 /import/ —— 它必须是无 IO、零 import 的纯层'
# tests 9
# pass 8
# fail 1
EXIT=1
