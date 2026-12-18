### 对照 before → after

| 脚本 | before EXIT | before ✓/✗ | after EXIT | after ✓/✗ | 变化 |
|---|---|---|---|---|---|
| e2e-crypto-recon-outside-token | 0 | 59/0 | 0 | 59/0 | 无 |
| e2e-recon-selfheal | 0 | 89/0 | 0 | 89/0 | 无 |
| e2e-recon-support-claim | 1 | 94/16 | 0 | 110/0 | 有 |
| e2e-recon-trace | 0 | 61/0 | 0 | 61/0 | 无 |

✗ 行的变化:
- **e2e-recon-support-claim**
  - after 不再红:✗ T② TRON(接口):挂着清单外误报单 → 回「不收」话术,不建单(not_accepted) — {"ok":true,"data":{"outcome":"merged","conclusion":null,"conclusionLabel":"同一笔已有未关闭的差错单(没有另建,已追加反馈)","playerReply":"已确认收到,正在为您处理","detail":"同一笔已有未关闭的差错单,并进这张、加了一条笔记,没有另建","creditedAt":null,"exception":{"id":"cmummfv7m00e5gp9qytj0s5n2","kind":"ours_missing","kindLabel":"对方有我方无","dimension":"D01","sev
  - after 不再红:✗ T② EVM(合约只在 tokenSymbol 那种写法):同样回「不收」 — {"outcome":"merged","conclusion":null,"conclusionLabel":"同一笔已有未关闭的差错单(没有另建,已追加反馈)","playerReply":"已确认收到,正在为您处理","detail":"同一笔已有未关闭的差错单,并进这张、加了一条笔记,没有另建","creditedAt":null,"exception":{"id":"cmummfv7r00eagp9q59h9wa7v","kind":"ours_missing","kindLabel":"对方有我方无","dimension":"D01","severity":"CRITICAL","status":"OPEN","source":"SYSTEM"},"player":{"id":"cmummfv1d00bzgp9q0ddlee2w","username":"t19b-pe-1790683010586"}}
  - after 不再红:✗ T② 旧单不加笔记、不记「并进」审计
  - after 不再红:✗ T③ 回「这笔已入账」、不建单、带入账时刻 — {"outcome":"merged","conclusion":null,"conclusionLabel":"同一笔已有未关闭的差错单(没有另建,已追加反馈)","playerReply":"已确认收到,正在为您处理","detail":"同一笔已有未关闭的差错单,并进这张、加了一条笔记,没有另建","creditedAt":null,"exception":{"id":"cmummfv9g00ejgp9qoc4ehera","kind":"ours_missing","kindLabel":"对方有我方无","dimension":"D01","severity":"CRITICAL","status":"OPEN","source":"SYSTEM"},"player":{"id":"cmummfv1d00bzgp9q0ddlee2w","username":"t19b-pe-1790683010586"}}
  - after 不再红:✗ T③ 不并进那张误报单(没加笔记、单子不关、没记并进审计)
  - after 不再红:✗ T③b 同交易里别的玩家那笔已入账(我方单序号 0)、pE 这笔(回执第 1 条)没入账 → 不说「已入账」,建 ① 严重单 — {"o":"credited","c":"credited"}
  - after 不再红:✗ T③b 建的单是 pE 那笔(收款地址 = pE 的充值地址、金额 2)
  - after 不再红:✗ T④a 去重键与 D01 无序号那一类逐字相同(取数层复合事实键),快照无序号 — D01:ours_missing:NILE:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:0 vs D01:ours_missing:NILE:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:USDT:TRse2k3WKTkqGTmmrv8evsydFdeUWaBJfy:TNcDoXkEb4BdkGTHwC9jJQiL1ayUnJuo97:4000000
  - after 不再红:✗ T④a 客服先建、系统随后跑 D01 撞同一笔(TRON 无序号)→ 仍是一张单(复现计数 +1) — {"d01":"complete","rows":[["D01:ours_missing:NILE:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:0",1],["D01:ours_missing:NILE:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:87ba1f4490c8e3cfe91fd3621582ce2b20eafcfae6a6c9e2cc268700ae4779e3:USDT:TRse2k3WKTkqGTmmrv8evsydFdeUWaBJfy:TNcDoXkEb4BdkGTHwC9jJQiL1ayUnJuo97:4000000",1]]}
  - after 不再红:✗ T③b / T④a 系统随后跑 D01:pE 那笔撞上客服建的同一张(仍一张、复现 +1),pE2 那笔按三键配上已入账单、不建单 — [["ours_missing",1,true]]
  - after 不再红:✗ T① EVM:重查判出清单外代币 → 单子自愈关(已自愈) — OPEN
  - after 不再红:✗ T① EVM:有系统笔记(写明结论从「核不了」变「币种不收」、随之关单)+ 自愈笔记 — ["建单","客服代玩家反馈:t19b-cs-e-1790683010586-719466@e2e.local 2026-09-29T11:57:07.876Z(当场点查结论:核不了(点查失败) —— 链上节点没有响应或返回了错误,已记为「核不了」,系统会自动重查) 原始报错(给运营):RPC 请求失败:could not coalesce error (error={ \"code\": -32000, \"message\": \"节点故障(桩模拟):eth_getTransactionReceipt 暂时不可用\" }, payload={ \"i","后台重新点查:结论「核不了(点查失败)」→「查到了,打到了该玩家的充值地址,但币种不是本平台在这条链上收的币(不建单)」(打到该玩家充值地址的 1 笔转账,币种都不是本平台在这条链上收的币)"]
  - after 不再红:✗ T① EVM:有一条自愈审计 recon.exception.autocleared
  - after 不再红:✗ T① TRON:重查判出清单外代币 → 单子自愈关(已自愈) — OPEN
  - after 不再红:✗ T① TRON:有系统笔记(写明结论从「核不了」变「币种不收」、随之关单)+ 自愈笔记 — ["建单","客服代玩家反馈:t19b-cs-e-1790683010586-719466@e2e.local 2026-09-29T11:57:07.894Z(当场点查结论:核不了(点查失败) —— 链上节点没有响应或返回了错误,已记为「核不了」,系统会自动重查) 原始报错(给运营):TronGrid 返回非 2xx","后台重新点查:结论「核不了(点查失败)」→「查到了,打到了该玩家的充值地址,但币种不是本平台在这条链上收的币(不建单)」(打到该玩家充值地址的 1 笔转账,币种都不是本平台在这条链上收的币)"]
  - after 不再红:✗ T① TRON:有一条自愈审计 recon.exception.autocleared
