### 对照 base → before

| 脚本 | base EXIT | base ✓/✗ | before EXIT | before ✓/✗ | 变化 |
|---|---|---|---|---|---|
| e2e-chain-evidence-thirdparty | 0 | 57/0 | 0 | 57/0 | 无 |
| e2e-chain-evidence-thirdparty-evm | 0 | 69/0 | 0 | 69/0 | 无 |
| e2e-crypto-recon-d01 | 0 | 50/0 | 0 | 50/0 | 无 |
| e2e-crypto-recon-d02-d03 | 0 | 83/0 | 1 | 87/16 | 有 |
| e2e-crypto-recon-outside-token | 0 | 59/0 | 0 | 59/0 | 无 |
| e2e-crypto-recon-recheck | 0 | 87/0 | 1 | 74/13 | 有 |
| e2e-crypto-recon-t8e-fixes | 0 | 52/0 | 1 | 48/4 | 有 |
| e2e-crypto-recon-tron-match | — | — | 1 | 46/22 | 只跑了一边 |
| e2e-recon-backfill | 0 | 119/0 | 1 | 108/11 | 有 |
| e2e-recon-selfheal | 0 | 89/0 | 0 | 89/0 | 无 |
| http-e2e-chain-evidence-thirdparty-http | 0 | 27/0 | 0 | 27/0 | 无 |
| http-e2e-crypto-recon-circuit | 0 | 41/0 | 0 | 41/0 | 无 |
| http-e2e-crypto-recon-scanplan | 0 | 37/0 | 0 | 37/0 | 无 |
| http-e2e-recon-backfill | 0 | 24/0 | 0 | 24/0 | 无 |

✗ 行的变化:
- **e2e-crypto-recon-d02-d03**
  - before 新红:✗ ① TRON 这笔链上转出也没有被判成任何单(尤其不是 unregistered_outflow,观测无序号) — [{"kind":"unregistered_outflow","dimension":"D02"}]
  - before 新红:✗ ③⑩ 点查桩恰好被点了 3a/3b/3c/10/10b/10c/10d 七笔(没有误点其它单) — ["0x01a2f4da70c4f1aa69e63be11e097b15adaf076f2601066ca5455ddf31f1de79:0","0x159c566ecf9139505cbb23f06b2993ddcc72b30db86ef5baec62cd796308711c:0","0xbff42c9df12cc0f03f4be2ba3aaae70785a9f8102daaf3dab44838897cee4c22:0","0x98bcfd619c1d1cc77918ecea036c2f9369afb47b2521bafdb9768f221a1a590e:null","0x9d07d520703a9593279e0bcb3fcaf8d8b2dce5227c2cb5a4721c3f6d6256cda6:null","0x822394a137121dec561fa8ba29f08bb17bdfdb426e89ae4d68cb99157210f10d:null","0xe7b775b66f27df284f69c48f4b6da117cf866cf13b75982c510cb53157b6f62b:null","7b050faaccd72f43170efb237f6dbbfe41747cda39514cd7806c71bd08e04188:0"]
  - before 新红:✗ ⑥ 国库转出清单外代币 → 不建单 — [{"kind":"unregistered_outflow","dimension":"D02","chainRef":"63ca02db1db2d6868f7ab527d80d1da5aba2317ddbe68ef0375307a330ddad49","severity":"CRITICAL"}]
  - before 新红:✗ ⑥ 国库转出同名假 USDT(合约不同)→ 不建单 — [{"kind":"unregistered_outflow","dimension":"D02","chainRef":"43ea36ab6c28a492d7a850703ed8fe94e94cba30ecbc64a0c2580de63489f501","severity":"CRITICAL"}]
  - before 新红:✗ ⑥ D02 TRON 摘要:忽略清单外代币 2 笔(清单外 + 同名假币),不计应核 — {"status":"complete","tally":{"consistentCount":0,"mismatchCount":4,"unresolvableCount":0,"pendingCount":0,"expectedCount":4,"scannedCount":4},"dustIgnored":0,"builtExceptions":4}
  - before 新红:✗ ⑥ 充值地址转出清单外代币 → 不建单 — [{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0c587a499348ae38f2d1e502f7cf21d0de3cbbd726c3a5777358d1c5179250c","severity":"CRITICAL"}]
  - before 新红:✗ ⑥ D03 TRON 摘要:忽略清单外代币 1 笔 — {"status":"complete","tally":{"consistentCount":0,"mismatchCount":3,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3},"dustIgnored":0,"builtExceptions":3}
  - before 新红:✗ ⑦ 真 USDT 零值转出(投毒)· 国库 → 不建单 — [{"kind":"unregistered_outflow","dimension":"D02","chainRef":"d43896d500e8c73f886f090b2b5a3319e8a6d2f4734f00cd6b9d98c91735837f","severity":"CRITICAL"}]
  - before 新红:✗ ⑦ D02 TRON 摘要:灰尘 +1 — {"status":"complete","tally":{"consistentCount":0,"mismatchCount":4,"unresolvableCount":0,"pendingCount":0,"expectedCount":4,"scannedCount":4},"dustIgnored":0,"builtExceptions":4}
  - before 新红:✗ ⑦ 真 USDT 零值转出 · 充值地址 → 不建单 — [{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0070cc052d1ff01e79a3f0bdacf4e14bd9974249a04651ebea1cd6775f1b9ca","severity":"CRITICAL"}]
  - before 新红:✗ ⑦ D03 TRON 摘要:灰尘 +1 — {"status":"complete","tally":{"consistentCount":0,"mismatchCount":3,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3},"dustIgnored":0,"builtExceptions":3}
  - before 新红:✗ ⑧ EVM 清单外那一行(合约只在 token 字段)· 国库转出 → 不建单,D02 忽略 1 — {"exc":[{"kind":"unregistered_outflow","dimension":"D02","chainRef":"0x159219dc90788470f120c0f0507a135f016da0248fafbed4e04110a43c88f1f0","severity":"CRITICAL"}],"r14EvmD02":{"status":"complete","tally":{"consistentCount":0,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":2,"scannedCount":2},"dustIgnored":0,"builtExceptions":2}}
  - before 新红:✗ ⑧ EVM 清单外那一行 · 充值地址转出 → 不建单,D03 忽略 1 — {"exc":[{"kind":"unregistered_outflow","dimension":"D03","chainRef":"0xc40f880a1490fac124b3d1ee77b62a7ffcf2b46881e77d0bc613f50d11b42fa4","severity":"CRITICAL"}],"r14EvmD03":{"status":"complete","tally":{"consistentCount":0,"mismatchCount":1,"unresolvableCount":0,"pendingCount":0,"expectedCount":1,"scannedCount":1},"dustIgnored":0,"builtExceptions":1}}
  - before 新红:✗ ⑨ 被忽略的不计入应核:D02 TRON 应核 = 1(只有 ⑨ 那笔)、D03 TRON 应核 = 1 — [{"consistentCount":0,"mismatchCount":4,"unresolvableCount":0,"pendingCount":0,"expectedCount":4,"scannedCount":4},{"consistentCount":0,"mismatchCount":3,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3}]
  - before 新红:✗ ⑭ C 一共只建 3 张单(⑨ 三笔),没有熔断 — [{"kind":"unregistered_outflow","dimension":"D02","chainRef":"63ca02db1db2d6868f7ab527d80d1da5aba2317ddbe68ef0375307a330ddad49","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"43ea36ab6c28a492d7a850703ed8fe94e94cba30ecbc64a0c2580de63489f501","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"d43896d500e8c73f886f090b2b5a3319e8a6d2f4734f00cd6b9d98c91735837f","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"10a33a3041a93c301778942f71368dff32bb1843bc96508a960e31d27bb4f399","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0c587a499348ae38f2d1e502f7cf21d0de3cbbd726c3a5777358d1c5179250c","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"0x159219dc90788470f120c0f0507a135f016da0248fafbed4e04110a43c88f1f0","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"0x6816d4ec4c57206b42fb2fa40f327db17cd9a8375e19f2ba91ed401efc6b92ef","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"0xc40f880a1490fac124b3d1ee77b62a7ffcf2b46881e77d0bc613f50d11b42fa4","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0070cc052d1ff01e79a3f0bdacf4e14bd9974249a04651ebea1cd6775f1b9ca","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"c59f8dfc4411f8f4d1d9e0d19b598918e46b2a1e2aee0ae3da4da7132a7e22c8","severity":"CRITICAL"}]
  - before 新红:✗ ⑩ 隔离:C 名下的单只来自 C 自己的观测 — [{"kind":"unregistered_outflow","dimension":"D02","chainRef":"63ca02db1db2d6868f7ab527d80d1da5aba2317ddbe68ef0375307a330ddad49","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"43ea36ab6c28a492d7a850703ed8fe94e94cba30ecbc64a0c2580de63489f501","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"d43896d500e8c73f886f090b2b5a3319e8a6d2f4734f00cd6b9d98c91735837f","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"10a33a3041a93c301778942f71368dff32bb1843bc96508a960e31d27bb4f399","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0c587a499348ae38f2d1e502f7cf21d0de3cbbd726c3a5777358d1c5179250c","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"0x159219dc90788470f120c0f0507a135f016da0248fafbed4e04110a43c88f1f0","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D02","chainRef":"0x6816d4ec4c57206b42fb2fa40f327db17cd9a8375e19f2ba91ed401efc6b92ef","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"0xc40f880a1490fac124b3d1ee77b62a7ffcf2b46881e77d0bc613f50d11b42fa4","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"d0070cc052d1ff01e79a3f0bdacf4e14bd9974249a04651ebea1cd6775f1b9ca","severity":"CRITICAL"},{"kind":"unregistered_outflow","dimension":"D03","chainRef":"c59f8dfc4411f8f4d1d9e0d19b598918e46b2a1e2aee0ae3da4da7132a7e22c8","severity":"CRITICAL"}]
- **e2e-crypto-recon-recheck**
  - before 新红:✗ ⓪定时轮四数:一致 4(两笔观测 + 两张 D20)、不一致 0 — [4,2,0,0,6,6]
  - before 新红:✗ ⓪定时轮零建单 — {"status":"complete","tally":{"consistentCount":4,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":6,"scannedCount":6},"dustIgnored":0,"builtExceptions":2,"outsideTokenIgnored":0}
  - before 新红:✗ ①该窗口最新结论变为 T+1 的正常判定:一致 2 · 不一致 0 · 核不了 0 · 待判 0 — [2,1,0,0,3,3]
  - before 新红:✗ ②前置:当天已有一张 ours_missing(D2) — [["ours_missing",1],["ours_missing",1]]
  - before 新红:✗ ②当天已有的单只 seenCount 递增(1 → 2) — 1
  - before 新红:✗ ⑤前置:当天两笔提现都对上(零建单) — {"status":"complete","tally":{"consistentCount":4,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":6,"scannedCount":6},"dustIgnored":0,"builtExceptions":2}
  - before 新红:✗ ⑤D02 全窗口只多这一张单 — ["unregistered_outflow","unregistered_outflow","reorg"]
  - before 新红:✗ ⑨熔断记录的 trigger = RECHECK_T1、候选 101 — {"id":"cmumj7ti700g794zh5ysa7yyg","tenantId":"cmumj6lv5004a94zh8p4avaxd","dimension":"D01:NILE","windowDate":"2026-09-29","trigger":"RECHECK_T1","candidateCount":102,"threshold":100,"status":"OPEN","decidedBy":null,"decidedAt":null,"createdAt":"2026-09-29T10:26:53.600Z"}
  - before 新红:✗ ⑨放行后立即判定:逐笔建 101 张 — {"id":"cmumj7ti700g794zh5ysa7yyg","status":"RELEASED","judge":{"status":"complete","builtExceptions":102}}
  - before 新红:✗ ⑨放行后建的单都标 T+1 复核发现 — 102
  - before 新红:✗ ⑯前置:定时轮开出一张 amount_diff,差额 1 个币,不带复核发现标 — [["ours_missing",null,{"to":"TPvEhBNUk2WLMJNkoi3BXK2ktvRrxBU6Fi","from":"TCHDRdQPaRbE6nZ45YTB3HtR5WSSguD12P","txHash":"17509e4f510070690be18c23ce47c2b0b513a284b873986e6ff0936411543c80","factKey":"17509e4f510070690be18c23ce47c2b0b513a284b873986e6ff0936411543c80:USDT:TCHDRdQPaRbE6nZ45YTB3HtR5WSSguD12P:TPvEhBNUk2WLMJNkoi3BXK2ktvRrxBU6Fi:9000000","decimals":6,"logIndex":null,"tokenSymbol":"USDT","tokenContract":"TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf","valueBaseUnits":"9000000"}],["theirs_missing",null,{}]]
  - before 新红:✗ ⑯T+1 复现的是同一张单,证据变了(差额 1 → 2、seenCount 1 → 2),没有新建 — [[true,null,2],[false,null,2]]
  - before 新红:✗ ⑯建单审计仍只有定时轮那一条(操作人不是复核发现) — [{"actorLabel":"系统(D01 加密充值勾对)"},{"actorLabel":"系统(D01 加密充值勾对)"}]
- **e2e-crypto-recon-t8e-fixes**
  - before 新红:✗ ①TRON D01 四数:一致 3(充值 + D20 + 归集转入)· 不一致 0 — [2,1,1,0,4,4]
  - before 新红:✗ ①TRON 这一轮零建单 — {"status":"complete","tally":{"consistentCount":2,"mismatchCount":1,"unresolvableCount":1,"pendingCount":0,"expectedCount":4,"scannedCount":4},"dustIgnored":0,"builtExceptions":1,"outsideTokenIgnored":0}
  - before 新红:✗ ①TRON 删掉之后全租户也只有这 1 张差错单
  - before 新红:✗ ①全程没有点查(充值那笔已对上) — ["12d7e7ef80690bc30146cb1720cd1b8602a0974f265c4f80ede977a0c27f6bc5","12d7e7ef80690bc30146cb1720cd1b8602a0974f265c4f80ede977a0c27f6bc5"]
- **e2e-recon-backfill**
  - before 新红:✗ 前置:e2e-t9c-b-mumjemb0 定时轮 D01 建单 0 — {"consistentCount":2,"mismatchCount":1,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3}
  - before 新红:✗ 前置:e2e-t9c-o10-mumjemb0 定时轮 D01 建单 1 — {"consistentCount":2,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":4,"scannedCount":4}
  - before 新红:✗ 前置:e2e-t9c-o3-mumjemb0 定时轮 D01 建单 1 — {"consistentCount":2,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":4,"scannedCount":4}
  - before 新红:✗ 前置:e2e-t9c-r-mumjemb0 定时轮 D01 建单 0 — {"consistentCount":2,"mismatchCount":1,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3}
  - before 新红:✗ ③(10 天)回补新建恰好 3 张(另 1 张是定时轮就有的不明来款) — [["D01","ours_missing"],["D01","unidentified_inflow"],["D01","reorg"],["D02","reorg"],["D03","field_diff"]]
  - before 新红:✗ ⑩T+1 复核遇到 10 天前的窗口,已入账那笔消失 → 仍 theirs_missing(不按窗口年龄改判) — ["ours_missing","theirs_missing"]
  - before 新红:✗ ⑩T+1 复核的标仍是「T+1 复核发现」 — {"to":"TU3x9ZCbCf6PSBrZTHLfMEga3exmqZmgFh","from":"TMh6LWk8fSPLTwetX2kfgXbqwXpXyLHePT","txHash":"e5333bda97ebc38eef74b7328d66f2b4482c3bc0df32d7ff6c8f3462ebb90d49","factKey":"e5333bda97ebc38eef74b7328d66f2b4482c3bc0df32d7ff6c8f3462ebb90d49:USDT:TMh6LWk8fSPLTwetX2kfgXbqwXpXyLHePT:TU3x9ZCbCf6PSBrZTHLfMEga3exmqZmgFh:4000000","decimals":6,"logIndex":null,"tokenSymbol":"USDT","tokenContract":"TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf","valueBaseUnits":"4000000"}
  - before 新红:✗ ⑩定时轮(不带本轮事实键)仍读全窗口观测:那笔旧观测照样勾上 → 零新建、不一致 0 — {"consistentCount":1,"mismatchCount":2,"unresolvableCount":0,"pendingCount":0,"expectedCount":3,"scannedCount":3}
  - before 新红:✗ ⑦回补轮不被定时轮那条 OPEN 记录吞掉:自己熔断、自开一条 BACKFILL 记录、告警 1 次 — ["circuit_broken",1,1]
  - before 新红:✗ ⑦放行后立即判定:逐笔建 101 张 — {"id":"cmumjfs8400kadhdhvh8f9lix","status":"RELEASED","judge":{"status":"complete","builtExceptions":102}}
  - before 新红:✗ ⑦放行后建的单都标「历史回补发现」 — 102
