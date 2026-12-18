### 对照 before → after

| 脚本 | before EXIT | before ✓/✗ | after EXIT | after ✓/✗ | 变化 |
|---|---|---|---|---|---|
| e2e-audit-same-tx | 0 | 68/0 | 0 | 68/0 | 无 |
| e2e-crypto-recon-d01 | 0 | 50/0 | 0 | 50/0 | 无 |
| e2e-crypto-recon-tron-match | 0 | 68/0 | 0 | 68/0 | 无 |
| e2e-deposit-credit | 0 | 28/0 | 0 | 28/0 | 无 |
| e2e-deposit-scan-lag | 0 | 26/0 | 0 | 27/0 | 有 |
| e2e-deposit-tron-multi-transfer | 1 | 25/28 | 0 | 53/0 | 有 |

✗ 行的变化:
- **e2e-deposit-tron-multi-transfer**
  - after 不再红:✗ ① 同租户两地址:两笔各入账一次 — CREDITED@TKApQh:f:0/li=0
  - after 不再红:✗ ① 两名玩家各收到自己那笔 — 500 / 0
  - after 不再红:✗ ① 订单下标写真实回执下标(0 / 1)、键为 交易号#下标 — f:0 li=0 · undefined li=undefined
  - after 不再红:✗ ① 订单与分录同租户同玩家、借贷相抵、每单恰一条分录
  - after 不再红:✗ ② 跨租户两地址:各入各的租户 — CREDITED@TSW7Bc:0:0/li=0
  - after 不再红:✗ ② 隔离:订单与分录同租户同玩家(A 租户的单不记 B 的账,反之亦然)
  - after 不再红:✗ ② 两边余额各自正确
  - after 不再红:✗ ③ 同地址不同金额:两笔各入账一次 — CREDITED@TDBNaS:e:0/li=0
  - after 不再红:✗ ③ 余额 = 两笔之和 — 200
  - after 不再红:✗ ③ 订单与分录同玩家、借贷相抵
  - after 不再红:✗ ④ 同地址同金额:两笔各入账一次(下标 0 / 2) — CREDITED@TC9ieC:c:0/li=0
  - after 不再红:✗ ④ 清单外代币那一条不入账 — 500
  - after 不再红:✗ ④ 订单与分录同玩家、借贷相抵
  - after 不再红:✗ ⑤ 游标重置后重扫 + 玩家重扫:不多入账 — tx1 1 · tx4 1
  - after 不再红:✗ ⑤b 扫链与两次重扫并发:两笔仍各入账一次 — CREDITED@TVFzmS:6:0/li=0 bal=400
  - after 不再红:✗ ⑤b 并发下分录也只有两条 — 1
  - after 不再红:✗ ⑥ 另一笔(当年被吞的)入账 — B=0
  - after 不再红:✗ ⑥b 旧单抵一笔、另一笔补入账(共两张已入账单,余额 10,不是 15) — CREDITED@TRehYE:d:2/li=2 bal=500
  - after 不再红:✗ ⑦ 发了运维告警(正文带交易号) — 新告警 0 条
  - after 不再红:✗ ⑦ 玩家重扫把它记成「其它跳过」,不说成「已入过账」 — {"network":"NILE","lookbackSeconds":2592000,"found":1,"credited":0,"confirming":0,"alreadyCredited":1,"belowMin":0,"otherSkipped":0}
  - after 不再红:✗ ⑧ 回执拉不到:不入账(也不按 交易号:0 入) — CREDITED@TJhXet:6:0/li=0
  - after 不再红:✗ ⑧ 游标不动 — cursor=1790678724979
  - after 不再红:✗ ⑧ 留痕记 error — ok undefined
  - after 不再红:✗ ⑨ A 的失败留痕单保持失败(改前:被 B 的钱改成已入账) — A 的单:CREDITED:0:0 · 已入账单 单挂=A/分录记=B
  - after 不再红:✗ ⑨ A 收不到「充值到账」通知 — A 收到 1 条
  - after 不再红:✗ ⑨ B 正常入账:钱落在 B 自己名下的订单上(订单与分录同一玩家) — B 的单:无 · B=500 · 单挂=A/分录记=B
  - after 不再红:✗ ⑨b 失败留痕单被别的钱命中 → 不改写(仍 FAILED)、不入账、不通知 — Q1 单=CREDITED · 结果={"status":"credited","orderId":"cmumm0nwy007llarsgmwcf4tn"} · Q1 通知 1 · Q2=500
  - after 不再红:✗ ⑩ 键 交易号#0、订单下标 0 — 7:0 li=0
