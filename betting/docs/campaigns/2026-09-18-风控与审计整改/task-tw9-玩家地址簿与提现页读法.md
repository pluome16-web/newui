# TW9 · 玩家地址簿与提现页:手机上读得清、新地址冷静期事前看得到(T2 档 · 走查清单 #25 #26 #27 #28,#29 视数据而定)

> 战役「风控与审计整改」G3 走查清单(D-387)分诊后的修补单,**D-395 / D-397「验证深度分档」试行样本第 2 张**;派单模式:自动(D-373);**与合并卡 TW7/8 同批并行(D-397 的并行试验)**,两张用不同端口段;模型 Sonnet 5。**PRD 免**(展示与话术层;判定与规则不动)。

## 1. 背景(业务语言)

走查员以玩家身份在 375px 手机宽度上走了「新收款地址冷静期」这条新规则(默认 24 小时,首次用到的新地址要等一等才能提现),规则本身对,但**玩家读不出来**:

| 走查条 | 现状 | 应该 |
|---|---|---|
| **#26** 地址簿(375px)自动记入的那一行 | 备注「首次提现自动记入」被截成「首次提现…」;地址折成 6 行;红字「冷静期中,将于 9 月 22 日 09:53 可用」折成 4 行;右边链族标签 + 复制 + 删除三样占宽。桌面 1440 则整齐 | 手机上这一行**读得清**:冷静期状态(玩家最想看的)放显眼位置且不折成 4 行;地址可换行但不占 6 行;操作(复制 / 删除)在窄屏放到下一行或收成一排,不挤占内容宽度。**字号不许小于 12px,不缩字换空间**(`frontend-aurora.md` 字号规矩),放不下就改布局 |
| **#27** 提现页选地址 | 地址簿里有冷静期中的地址时,选择按钮只写「我的交易所 · 0x2222…2222」,**没有任何「冷静期中 / 几点可用」标记**;选了、填完、提交才被同一句红框拒绝;提现页正文也没有「新地址要等一等」的事前提示(接口其实下发了冷静期时长) | 选择按钮上**冷静期中的地址带标记**(用已有的 `cooling` / `coolingLabel`,服务端算好的整句,玩家端不自己算);提现页在地址处有一句**事前提示**(如「首次使用的新收款地址需等待一段时间后才能提现」;若租户配置了具体小时数且接口已下发就写出来,**没有下发就不写数字**,不许写死 24;冷静期为 0 / 关闭时这句不出现) |
| **#28** | ① 手动绑定新地址后只提示「地址已添加」(淡绿底淡绿字,对比度低),不提冷静期;提现成功「提现申请已提交……」同样淡绿;② 「首次提现自动记入」这个**来源说明**被当作地址的**名字**显示在提现页选择按钮上 | ① 成功提示改成读得清的对比度(用设计系统已有令牌,不写裸十六进制;先看 `docs/design-system.md` 与已有提示样式);「地址已添加」在新地址仍要冷静期时补一句「这个新地址需等待冷静期后才能提现」(用服务端下发的状态判,不自己算);② 名字是那个固定来源说明(`withdrawalCooldownSpec.ts` 的 `AUTO_RECORDED_ADDRESS_LABEL`)时,选择按钮与地址簿里**不当名字显示**,显示成地址短写 + 一个小标签「自动记入」 |
| **#25** 冷静期拒绝话术 | 提现到全新地址被拒:「为保护账户安全,首次使用的新收款地址需等待 24 小时后才能提现到它,预计 9 月 22 日 09:53 起可以。」清楚,但没说这个地址**已被记进地址簿** | 补一句「这个地址已记入你的地址簿,到时间后在提现页选它即可」(话术在冷静期纯层,只改字面量,**不动判定与闸序**) |
| **#29** 删除确认 | 固定一整段,两种情形都写(已提现过 / 从没提现成功过),让玩家自己对号入座 | **只在页面已有「这一行是否提现成功过」的数据时**才按行分情形;**没有就不改并写进回报 ④**(不许为这句话新增接口字段) |

**明确不在本单**:冷静期的判定 / 闸序 / 时长 / 默认值(T53 已定)· 提现风控与限额 · 黑名单话术 · 后台任何页面。**若你发现要改 `assertWithdrawalLimits` 的判定逻辑或接口下发的字段,当场升 T3 停下报。**

## 2. 要做的事

1. `src/components/wallet/AddressBookManager.tsx`:窄屏行布局(#26),来源说明不当名字(#28②),「地址已添加」提示(#28①);#29 视数据。
2. `src/components/wallet/WithdrawForm.tsx`(选择按钮 + 事前提示 + 成功提示对比度,#27 #28)与 `src/components/wallet/fields.tsx` / `addressBook.ts`(只在需要传现有字段时改)。
3. `src/lib/withdrawalCooldownSpec.ts`:拒绝话术补一句(#25)、来源说明的显示判定(纯函数,如 `isAutoRecordedLabel`,组件只调它)。**不新增 `src/lib/` 文件**(避免与并行的合并卡在 `docs/modules.md` 清单块上冲突);要加函数就放进这个已有文件。
4. 玩家页规矩:颜色只用 `--au-*` 令牌;每个新元素在昼夜两模式下成立(至少看默认明亮一次);写 `flex-wrap` / `min-w-0`,不撑宽文档;首渲染不取服务端与浏览器必然不同的值;文案不指方位词(说入口名字)。

## 3. 完成判据

**档位 T2**(理由:改了运行时展示分支(冷静期标记 / 名字显示判定)与手机布局,话术只改字面量;不碰判定 / 闸序 / 接口字段 / 发钱扣钱;若要改这些当场升 T3 停下报)。**基线 `# tests` = `7995`**(TF1 合并后的数;你不再跑基线,收尾写「`7995` + 新增 = 终数」;开发中验单个文件用 `PATH="$PWD/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs 单测 -- tsx --test test/<文件>.test.ts`)。

先证明测量工具是对的(一条,不多写):「来源说明不当名字」的判定函数与冷静期标记的显示分支**两个方向都要断**(是来源说明 / 不是;冷静期中 / 已可用);量手机布局前先拿一个已知行数的元素核对读数脚本,读数对不上先解释差。

行为:
1. **实机(D-395 §4:玩家页 375 与桌面各一次)**:造一个玩家夹具(用户 + 程序化玩家会话,口径照抄 `src/lib/auth.ts` 的会话签发,**少走登录接口**;可读 `scripts/e2eFixture.ts` 的 `fixtureTenant` 作原型;**只按自己建的租户 id / 前缀清理,不清全表**),地址簿里造三行:自动记入的冷静期地址 · 手动绑定的冷静期地址 · 已可用的地址。在 **375 与 1440** 各看:地址簿(#26 那一行读得清,冷静期状态不折成 4 行)· 提现页选择按钮(冷静期中的带标记;来源说明不当名字)· 事前提示 · 成功提示对比度(用浏览器量前景 / 背景对比度,写数字)· 提现到冷静期地址被拒的红框话术含新增那句;控制台零报错。dev 服务端口 **3210–3219**(并行的合并卡用别的段);登录接口限流每 5 分钟 8 次,尽量不走。
2. 冷静期为关闭(0)的租户:事前提示不出现、标记不出现(造第二个夹具租户配置或改夹具租户配置验证)。
3. 既有守卫全绿:`test/memberCenter.test.ts` · `test/playerFontScale.test.ts`(字号不小于 12px)· `test/usdDisplayGuard.test.ts` · `test/hydrationSafety.test.ts` · 钉冷静期的测试(`ls test | grep -i "cooldown\|addressBook\|withdrawalAddress"`)· `test/fiatRemainder.test.ts`(玩家文案不指方位);改锚只随形状改、意图不变,**红了不许改判定 / 加豁免 / 改措辞让它绿**(纪律 ②ᵈ)。

证伪(**2 份上限,只做这两处最易假绿的**;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项):
- **F1** 把「来源说明不当名字」的判定改成恒为假 → 对应单测红并点名(单测要真走到「名字等于来源说明」的入参,不只 grep)。
- **F2** 把选择按钮上冷静期标记的分支去掉(或改成恒不显示)→ 标记的断言红并点名(组件层断言或接线断言,不能只钉函数)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 375 与桌面各一次,见上 |
| 玩家侧规则 / 状态词 / 条款类口径 → `docs/knowledge-base-player.md` | ✅ 先 `grep -n "冷静期\|地址簿" docs/knowledge-base-player.md`,**只有与新增话术 / 标记矛盾或缺漏时才改**,遵守该文件顶部约定(不写具体数值);没有就不改并在回报 ② 说明 | 玩家看到的话变了,AI 客服不能与之矛盾 |
| 改业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 只改展示与话术(并行的合并卡也不改它) |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 本单不新增 `src/` 文件 |
| 功能清单 / `product-architecture.md` | ❌ | 无新功能 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署) | ❌ | 无 |

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx,不加 `head`);`typecheck` 若红先核是不是主树 Prisma 客户端过期(L-156)。实机只杀自己起的进程(按 PID 或自己端口),禁止 `pkill -f next-server` / `pkill node`;夹具用完清掉并回查残留。

## 4. 文件触碰面

- 写:`src/components/wallet/AddressBookManager.tsx` · `src/components/wallet/WithdrawForm.tsx` · `src/components/wallet/fields.tsx` · `src/components/wallet/addressBook.ts`(后两者只在需要时)· `src/lib/withdrawalCooldownSpec.ts` · 相关测试 · `docs/knowledge-base-player.md`(仅上表触发时)· `docs/campaigns/2026-09-18-风控与审计整改/verify/tw9/`
- **不碰**:`prisma/` · `src/lib/withdrawals.ts` 的判定 / 闸序 · 地址簿与提现接口的下发字段 · 后台任何页面与文件 · 并行的合并卡的写入路径(`src/app/admin/risk/**` · `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/app/admin/risk-policy/**` · `src/app/admin/audit/**` · `src/app/admin/operators/**` · `src/lib/riskPolicySpec.ts` · `src/lib/adminAuditList.ts` · `src/lib/auditActionLabels.ts` · `src/lib/adminColumnWidths.ts` · `src/app/api/admin/operators/route.ts`)· `docs/modules.md` · `docs/flows.md` · `docs/operations.md` · `docs/handover-deployment.md` · `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;别人在途的文件一个都不许动(含 `git stash`);**本单与合并卡 TW7/8 并行,你只写第 4 节「写」列表里的路径**。
- 读 `.claude/rules/frontend-aurora.md`(令牌 / 字号 / 玩家文案不指方位 / 一行放不下允许换行)· `change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `money-and-ledger.md` 里「拒绝话术必须说得出还差多少 / 什么时候可以」一条。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告;可用 worktree 里的 node 小脚本按键名取值、不打印);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`;玩家侧用租户 Host(`*.localhost` 的独有域名)访问,Node `fetch` 会丢自定义 Host 头,需要时用 `scripts/e2eHostRequest.ts` 的 `postWithHost`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝,已知留白一律写进 ⑤),**第一句声明档位并给理由**;口径类问题给选择题 + 推荐,不自己猜;最后给出分支名与最终提交完整 40 位哈希,并写明「最终提交的树 = 三绿物证跑的树」。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按 D-395 / D-397 核验:读 diff、逐条对完成判据、对照原实现(承重,不省);T2 复证 1 份证伪;树恒等则不重跑全量、只跑本单新增 / 变更的测试文件;**并行同批里后合并的那一张按「不恒等」全量重跑一次,计入并行试验墙钟**。
