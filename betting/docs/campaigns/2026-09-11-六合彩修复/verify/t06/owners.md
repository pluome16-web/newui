# T06 · 降级登记表处置方逐条表 + 数法

> 事实源是代码:处置方在 `src/lib/cronDegradedOwner.ts` 的 `OWNER_OF`,判据在 `src/lib/cronDegraded.ts`。
> 本文件是 2026-09-13 定稿时的快照,**条数与归属以代码为准**,别照抄这里的数(L-114)。

## 1. 数法(先证明测量工具是对的)

跑法:`npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t06/measure.ts`

两种原理各数一遍,互相核:

- **① 真跑**:`test/degradedCorpus.ts` 给每个谓词喂摘要(全字段同值 · 只一个字段有值 · 两个字段一数一字符串),
  读到的字段由 Proxy 观测、反复喂到不再出现新字段;收集产出的句子,按「;」切段去数字后,数带 `**` 或反引号的。
- **② 字面量**:把 `cronDegraded.ts` 里含 4 个以上汉字的字符串字面量段切出来(跳过注释),数带 markdown 的;
  并核「每一段字面量都出现在 ① 的语料里」—— 核不上 = ① 漏了分支,① 的数不作数。

| 在哪个版本上数 | 登记表条数 | ① 真跑:带 markdown 的句段 | ② 字面量:带 markdown 的段 | ①② 覆盖核对 |
|---|---|---|---|---|
| `3cd05e10`(T03 回报、关卡验收时的版本) | 35 | 35 句 / 10 条任务 | **15 段**(14 段 `**` + 1 段反引号) | 104/104 |
| `093cd8e8`(本单开工,当前 master 基点) | 36 | **1 句** / 1 条任务 | **1 段**(反引号) | 116/116 |
| 本单改完 | 36 | **0** | **0** | 116/116 |

### 与三个旧数字各差在哪

- **台账「33 条」**:D-154 那条命令是 `grep -cE "^  '[a-z0-9-]+': \("`,**只数写成箭头函数的条目**,
  漏掉 `'cryptogame-status-probe': probeDegraded(…)` 与 `'elitehubz-status-probe': probeDegraded(…)` 两条。
  台账写下时(09-11)真实是 35 条;之后 `promo-holds-sweep`(积木台批 2,`eaddb2df`)经 09-13 汇流(`639bf88a`)进 master,变 36。
- **T03「6 处」**:T03 回报的行号 316/320/351/355/357/361,在 `3cd05e10` 上**全部是 `elitehubz-betdata-pull` 那一条**的文案 ——
  它只数了自己看到的那一段,没数全文件。
- **关卡验收「14 处」**:口径是「非注释行里出现在 push / return / 模板串里的 `**`」,在 `3cd05e10` 上与 ② 的 14 段星号一致;
  它没数反引号,所以比 ② 少 1。
- **为什么开工时只剩 1 处**:那 14 段星号**不是本单清的**,是 `eaddb2df`(09-11,积木台批 2,另一条线)顺手去掉的,
  09-13 汇流时随它进了 master。剩下那 1 处是目录同步里的一个反引号(`npx tsx scripts/category-key-backfill.ts`),本单去掉。

## 2. 处置方逐条表(36 条)

判法:**补救动作谁点得到**。今天租户侧服务状况页不含任何定时任务(D-220 定了不加),所以「租户处理」的含义是
「平台看到黄灯后,转给租户去某一页动手」—— 必须指得到那一页,守卫钉着。

结论:**36 条全部判为平台处理**。没有一条是「整条的补救动作都在租户后台」。

| 任务 key | 处置方 | 理由 |
|---|---|---|
| sgpay-order-poll | 平台 | 轮询积压与凭据 / 网络故障都在部署侧 |
| detail-archive | 平台 | 卡单要顺着结算链路查原因 |
| risk-band-refresh | 平台 | 空扫是任务自己没干活 |
| table-size-watch | 平台 | 分区 / 归档是数据库运维 |
| promo-emit-backfill | 平台 | 写入点漏 emit,是代码缺陷 |
| elitehubz-catalog-sync | 平台 · **混合** | 供应商接入、游戏库在平台后台;「场馆行建不出来」那档文案指向租户侧「场馆」页 |
| session-cleanup | 平台 | 保留期或条件写错 |
| catalog-audit | 平台 | 目录跨模块不一致,查同步与分类映射 |
| cryptogame-order-pull | 平台 | 供应商接口与保留期清理 |
| elitehubz-betdata-pull | 平台 | 与游戏方对账(游戏方结算在平台后台) |
| referral-milestone-sweep | 平台 · **判不清** | 补发失败可能是预算耗尽也可能是配置坏了,要先看日志 |
| promo-dispatch | 平台 | 投递队列终态失败 |
| promo-sweep-settle | 平台 · **混合** | 「规则没配预算 → 停发中」要租户在「营销预算」页配 |
| promo-holds-sweep | 平台 | 待清队列上涨是容量信号 |
| rebate-daily | 平台 | 日结失败,租户后台没有补发按钮 |
| vip-weekly | 平台 | 礼金发放失败或经验重算出错 |
| vip-monthly | 平台 | 同上 |
| vip-birthday | 平台 | 礼金发放失败 |
| vip-levelup-backfill | 平台 | 补发失败 |
| risk-sweep | 平台 | 巡检失败,租户无重跑入口 |
| lottery-tick | 平台 · **混合**(PO 已定) | D-220;其中「待录号 / 待审核」两档的动作在租户后台开奖管理页,顶栏待办已有落点 |
| cryptogame-orphan-sweep | 平台 | 账本纪元、退款失败要与供应商核 |
| cryptogame-status-probe | 平台 | 找供应商或研发 |
| elitehubz-status-probe | 平台 | 同上 |
| cryptogame-game-sync | 平台 | 平台游戏库 |
| cryptogame-daily-statement | 平台 | 平台后台游戏方结算 |
| backup-watchdog | 平台 | 部署运维 |
| ledger-audit | 平台 | 账本自洽核对 |
| bonus-expire | 平台 | 数据问题,租户后台无对应动作 |
| central-recon | 平台 | 自托管中心 |
| analytics-archive | 平台 | 系统侧 |
| dispatch-cleanup | 平台 | 系统侧 |
| promo-dispatch-backfill | 平台 | 写入点漏了,是代码缺陷 |
| profile-refresh | 平台 · **混合** | 「画像配置无效」要租户在「画像维度配置」页改 |
| solvency-check | 平台 · **混合** | 「链上资产覆盖不了负债」要租户补足资金(资金托管) |
| system-balance-rollup | 平台 | 要改实现 |

## 3. 清单:租户处置却指不到租户落点

**0 条。** 上表里凡是有一档该租户动手的(5 条混合),那一档的动作页在租户后台都存在:

| 任务 key | 该租户动手的那一档 | 租户后台落点 | 落点在不在 |
|---|---|---|---|
| promo-sweep-settle | 规则没配预算 → 停发中 | 营销管理 · 营销预算(`/admin/reward-budgets`) | 在 |
| profile-refresh | 画像配置无效 | 用户管理 · 画像维度配置(`/admin/user-profile`) | 在 |
| solvency-check | 链上资产覆盖不了玩家负债 | 资金管理 · 资金托管(`/admin/custody`) | 在 |
| elitehubz-catalog-sync | 场馆行建不出来 | 游戏管理 · 场馆(`/admin/venues`) | 在(文案里写的是「返水场馆」页,菜单名是「场馆」,本单按派单不改话术含义) |
| lottery-tick | 封盘待录号 / 录完号待审核 | 六合彩 · 开奖管理(`/admin/lottery`)+ 顶栏待办「六合彩待录号 / 待审核」 | 在(PO 按 D-220 定为平台) |

缺的不是落点,是**信号**:这 5 档租户自己看不到黄灯,只能等平台转告。要不要拆到分档级、要不要让租户看到自己那几档,
是产品决定,已进 `docs/roadmap.md`「挂起待决」一行。

## 4. 登记表之外、同样会进这张页面的 markdown(本单未改,上报)

`catalog-audit` 这条的降级文案是把目录核对的结论**原样透传**(`str(s, 'detail')`),而结论文字在
`src/lib/catalogAuditSpec.ts`,其中「自建二级归属挂错」那一句写着 `**返水也会按那个二级的档结算**`。
它不在本单文件触碰面内,而且本单的守卫喂的是假摘要、看不到透传进来的真文字 —— 列在回报「停下来的问题」里。
