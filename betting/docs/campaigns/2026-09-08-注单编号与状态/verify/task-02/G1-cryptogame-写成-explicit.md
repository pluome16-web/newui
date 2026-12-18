# G1 · 把 cryptogame 的 settlementSignal 写成 explicit(= D-77 之前的行为,每笔输局都判待结算)
#      → D-77 ①②③⑦ + ⑥ 必须红。这是「bug 翻面」那个形态本身。
not ok 25 - D-77 ② cryptogame 输局 · 过了预定结算时刻仍无派彩 → 不再等(它就是输了)
not ok 26 - D-77 ③ cryptogame · 预定结算时刻缺失(null)→ 不再等
not ok 29 - D-77 ⑥ 每家供应商都对「输局发不发结算消息」表过态
not ok 30 - D-77 ⑦ 折叠层:cryptogame 到点无派彩的局不再进悬单表(D-84 已接受)
# tests 31
# pass 27
# fail 4
EXIT=1
