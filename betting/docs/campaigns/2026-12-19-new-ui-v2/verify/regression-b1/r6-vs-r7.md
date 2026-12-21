# r6(终点 d978f4d)与 r7(战役起点 aac049f)失败步骤对照 · 继续跑模式

r6:步骤 189 · ✓ 178 · ❌ 11
r7:步骤 186 · ✓ 175 · ❌ 11

diff r6/failed r7/failed → 空(两边失败步骤逐条相同):
- ▶ D05法币逐笔复核 E2E
- ▶ 不明来款认领与挂账 HTTP E2E
- ▶ 人工入账统一入口 HTTP E2E
- ▶ 兄弟路径一致性 E2E
- ▶ 六合彩历史开奖导入 HTTP E2E
- ▶ 六合彩期次列表 HTTP E2E
- ▶ 原因必填 HTTP E2E(整期冲正 / 标记打款失败 / 撤销奖金)
- ▶ 审批闸接线行为用例 HTTP E2E
- ▶ 客服代建单 HTTP E2E
- ▶ 对账历史回补接口 HTTP E2E
- ▶ 返水明细游标分页 E2E

末行:
r6 KEEPGOING_FAILED 11 ["兄弟路径一致性 E2E","返水明细游标分页 E2E","D05法币逐笔复核 E2E","原因必填 HTTP E2E(整期冲正 / 标记打款失败 / 撤销奖金)","人工入账统一入口 HTTP E2E","审批闸接线行为用例 HTTP E2E","六合彩历史开奖导入 HTTP E2E","六合彩期次列表 HTTP E2E","不明来款认领与挂账 HTTP E2E","客服代建单 HTTP E2E","对账历史回补接口 HTTP E2E"]
r7 KEEPGOING_FAILED 11 ["兄弟路径一致性 E2E","返水明细游标分页 E2E","D05法币逐笔复核 E2E","原因必填 HTTP E2E(整期冲正 / 标记打款失败 / 撤销奖金)","人工入账统一入口 HTTP E2E","审批闸接线行为用例 HTTP E2E","六合彩历史开奖导入 HTTP E2E","六合彩期次列表 HTTP E2E","不明来款认领与挂账 HTTP E2E","客服代建单 HTTP E2E","对账历史回补接口 HTTP E2E"]

一次性库删后回查(两轮):betting_test / betting_test 
