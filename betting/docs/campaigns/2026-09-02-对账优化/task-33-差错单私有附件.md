# T33 · 差错单私有附件:凭证只有本租户对账人员登录后能看

> 战役「对账优化」一期插队卡。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:
> - PRD `docs/prd/2026-09-25-recon-private-attachments.md`(**已定稿,本卡以它为准**;卡里只写怎么切、怎么验);
> - 台账 D-454(PO 2026-09-25 定:做 / 5MB / 收 PDF 且查看记审计);
> - D-453(T4 首版把附件存进公开读的 `GameImage`,已退回留位);
> - L-180(涉及证据类存储,卡片必须写明谁能读、要不要登录、缓存头)。
>
> 前置:T4 已合本地 master。
>
> 流程档 **C**(schema + 服务 + 接口 + 后台页,跨 ≥3 层;新增 schema 模型)· 验证档 **T3**(新表 + 租户数据读口 = 租户隔离面)。执行者在回报第一句声明,可推翻。

## 1. 背景

差错单的凭证(银行流水、链上截图、对方后台截图)现在只能写文字、发在系统外。T4 首版附件存进了游戏图片的公开存储:不登录、不分租户、公共缓存一年,已退回留位。本卡做一个**只在本租户后台、登录后才能读**的附件存储,挂在差错单评论上。

## 2. 范围 + 明确不做

### 分两段(同 T3 的做法,D-440 ①)

worktree 里不许 `generate`(共享客户端)。先交表结构,指挥官落库、生成客户端后,再写服务和页面,这样类型是真的。

#### 第 ① 段:表结构 + 删列的全部消费方(**不 push、不 generate**)

1. `prisma/schema.prisma`:
   - 新增 `ReconAttachment`,字段、索引与约束照 PRD §5 第一条;
   - `noteId` 是**真外键** → `ReconExceptionNote`,`onDelete: Restrict`;
   - 模型注释写明「只追加,不许改删;与 `GameImage` 刻意分开,见 PRD」;
   - 删 `ReconExceptionNote.attachments` 列,原注释「上传附件是 T4 的事,这里先建列」一并删。
2. 删列的**全部**消费方同段改完,生成新客户端后全仓要能直接编译通过:
   - `src/lib/reconExceptions.ts` 里约 10 处 `attachments: []`;
   - T4 页面 / 类型 / 接口里对 `attachments` 的读写(`grep -rn "attachments" src/ test/ scripts/` 逐处过);
   - 测试里对这一列的断言同步删。
3. `src/lib/reporting.ts`:`ReconAttachment` 登记进被捕获集合,放在 `ReconExceptionNote` 旁边,写一段理由注释(与时间线同族;含文件内容,沿 `GameImage` 先例;PRD §10 最后一行的风险)。
4. `docs/data-model.md`:新表一行 + 删列;AUTO 块不手写,由指挥官合并后跑 `docs:sync`。
5. 回报后**停下**,等指挥官通知再做第 ② 段。

#### 第 ② 段:服务 + 接口 + 页面(开工前先 `git merge master`,拿到落库后的 schema)

1. `src/lib/gameImage.ts`:把「空文件 / 超体积」这一步抽成纯函数导出。**游戏图片的行为与报错文案一字不变**(既有测试照旧绿)。
2. `src/lib/reconExceptionAttachments.ts`(新,命名必须带 `reconException` 前缀,进禁 import 守卫):
   - **纯函数**:
     - 按文件头判真实类型,只认四种:PNG `89 50 4E 47 0D 0A 1A 0A` · JPEG `FF D8 FF` · WebP `RIFF????WEBP` · PDF `%PDF-`;
     - 与声报类型比对;
     - 单个 ≤ 5MB(5 × 1024 × 1024 字节,等号放行);
     - 每条评论 ≤ 5 个;
     - 文件名清洗:去路径、去控制字符、最长 120 字。
   - **取一份**:`where: { id, tenantId, exceptionId }`,三者任一不符就返回空。
   - 拒绝一律抛 `DomainError` 子类,文案给运营看,原样透出。
3. `src/lib/reconExceptions.ts` 的 `addNoteToException`:
   - 加可选的附件入参;
   - **同一个事务**里写评论、写附件行、`writeAudit(…, tx)` 写一条 `recon.attachment.uploaded`(元数据带每个附件的名字、大小、指纹);
   - 任何一步失败,整体回滚。
   - 不新增第二个写评论的入口。
4. 接口:
   - `[id]/note/route.ts`:收 multipart(正文 + 最多 5 个 `file`);JSON 不带文件的旧调用照旧可用。
   - **新增** `[id]/attachments/[attId]/route.ts`(GET):
     - 权限 `adminScope('recon.manage', { tenantOnly: true })`;
     - 取不到一律 404「附件不存在」;
     - 响应头照 PRD §3.2 四项:`Cache-Control: private, no-store` · `X-Content-Type-Options: nosniff` · `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` · `Content-Disposition`(图片 `inline` / PDF `attachment`,文件名 RFC 5987);
     - 成功后 `writeAuditBestEffort` 写 `recon.attachment.viewed`。
   - 详情接口:每条评论带附件元信息(id、名字、类型、大小),**不带内容**。
   - 新接口的限流按 T4 同一做法登记。
5. `ExceptionDetailDrawer.tsx`:
   - 评论框「添加附件」:只接受四种类型,前端先挡 5MB / 5 个,已选列表可移除;
   - 时间线每条评论下列附件:类型图标 + 名字 + 大小,点击新标签页打开读取接口;
   - **不做缩略图**(PRD §3.2 的两条理由);
   - 按 `admin-design.md`。
6. `auditActionLabels.ts` 两个新动作的中文标签。
7. 文档:
   - `flows.md` 差错台节一句「附件的存与读」;
   - `product-architecture.md` 差错台状态一句;
   - `modules.md`(仅 `docs:sync`);
   - `docs/compliance.md` 敏感数据清单加「差错凭证」一行;
   - `CHANGELOG`(执行者写,D-433)。

### 明确不做
PRD §2 非目标全部照搬:
- 玩家端上传;
- 附件删除 / 替换;
- 缩略图 / 内嵌预览;
- 病毒扫描;
- 对象存储;
- 平台超管跨租户看附件;
- 其他模块的附件。

另外:
- **不改** `/api/games/image/[id]` 与 `GameImage`;
- 不新增权限键;
- 不动差错单状态机与「什么状态能评论」的现有规则。

## 3. 交付物与取证

- 两段各一个提交(第 ② 段可多提交,不 amend)。
- 留档:`docs/campaigns/2026-09-02-对账优化/verify/t33/`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model / architecture | ✅ data-model | architecture 只写到模型族一级,差错族已在,不改 |
| flows | ✅ | 差错台节一句 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| change-map | ❌ | 不改「加功能动哪几层」的约定 |
| handover-deployment | ❌ | 无新环境变量、无常驻进程、无运维动作(存在库里,不接外部存储) |
| knowledge-base-player | ❌ | 后台功能,玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| CHANGELOG | ✅ | 一条 |

### 取证(本地 master `cbdbb17b` + T4 分支 `b3d734f3`,2026-09-25,指挥官核过)

```
src/lib/gameImage.ts:12    ALLOWED_MIME 只看浏览器声报的 file.type,无文件头校验
src/app/api/games/image/[id]/route.ts   不登录、不分租户、cache-control public max-age=31536000 immutable
prisma/schema.prisma:2394  ReconExceptionNote.attachments Json @default("[]")
src/lib/reporting.ts:284   'ReconException', 'ReconExceptionNote', 'ReconMatch'(被捕获)
test/reconExceptionImportGuard.test.ts:123   扫描面 = /^src\/lib\/reconException.*\.ts$/
src/lib/audit.ts:30 / :53  writeAudit(…, tx) · writeAuditBestEffort
T4 分支 reconExceptions.ts:171…616   约 10 处 attachments: []
```

## 4. 完成判据

**档位 T3**(新表 + 租户数据读口)。
- 基线 `# tests` 由指挥官在派单消息里给出(T4 合并后的全量数)。
- 15 条 todo 是 PO 定「照跑照报、不判红」的远端遗留(ADR-54),**不许去改**。
- 收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 判型纯函数逐格断言:
  - 四种真文件各一格;
  - 伪装两格(文本改名 `.png` · 声报 `image/png` 实为 PDF);
  - 体积 5MB 整放行 / +1 字节拒 / 0 字节拒;
  - 个数 5 放行 / 6 拒;
  - 文件名三格(带路径 · 带控制字符 · 超长)。
- 每一格单独断言,不合成「至少一项」。

### 行为(对应 PRD §4 逐条)
1. PNG + PDF 随评论提交 → 时间线出现评论和两个附件。读回的内容 `sha256` 与原文件一致;PNG 是 `inline`,PDF 是 `attachment`。
2. 以下 5 种拒绝:5MB + 1 · 空文件 · 第 6 个 · 改名伪装 · 声报与内容不符。每种都满足:原因可读、**评论表与附件表都没多出行**。
3. **隔离**:
   - 别的租户拿正确单号 + 附件号 → 404;
   - A 单附件号挂在 B 单路径下 → 404;
   - 未登录 / 本租户无 `recon.manage` → 后台接口既有拒绝码。
4. 读取响应头四项逐项断言。
5. `/api/games/image/<附件号>` → 读不到。
6. 审计:
   - 上传一条(元数据带名字、大小、指纹);查看一条。
   - 用 `_setAuditFailureForTest((a) => a === 'recon.attachment.uploaded')` **真调写评论函数** → 评论与附件都不落库。**不许测试自己替业务回滚**(L-178)。
7. 全仓 `grep` 不到对 `ReconExceptionNote.attachments` 的读写;`test/capture.test.ts` 绿;禁 import 守卫绿、且扫描面包含新文件。

### 实机(差错台详情抽屉 1440 一份;自己的实例、`betting_test`、自己的夹具租户)
- 抽屉里:上传 4.9MB 截图成功;5.1MB 被拒并显示原因。
- 点开图片,新标签页正常显示(响应头的安全策略没把看图页弄坏)。
- 点开 PDF 触发下载。
- 时间线附件行不撑破抽屉宽度;控制台零报错(`next dev`)。
- 抽屉不是表格:写「列宽 / 横滚 / 行高:不适用 · 本处无表格」。
- 读者:
  - 租户运营 / 财务(上传与查看);
  - 租户超管(操作日志里查得到谁看过)。
  - 中心托管与自托管同一份代码,各写一句。
- 造的数据只在自己的夹具租户里,用完删掉并回查为 0。

### 证伪(4 份,末行 `EXIT=1`,报错点名被拆项)
1. 取一份的查询去掉 `tenantId` 条件 → 跨租户那格红;
2. 去掉 `exceptionId` 条件 → 跨单那格红;
3. 判型改回只看声报类型 → 伪装那两格红;
4. 上传审计改成事务外尽力而为 → 审计失败回滚那格红。

恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。日志放你自己的 worktree `verify/t33/`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- **`scripts/test-rewards.mjs` 里名字带「差错」的 E2E 全部实跑**(服务层、读侧、HTTP 三个,外加你新写的),各贴末行 `EXIT=0`。改了 `addNoteToException` 就先 `grep` 出它在 `scripts/` `test/` 的全部调用方,逐个过(L-181:T4 返修只跑了自己改的两个,漏了早就在调它的第三个)。

## 5. 文件触碰面

**写**:
- `prisma/schema.prisma`(仅第 ① 段)
- `src/lib/reconExceptionAttachments.ts`(新)
- `src/lib/reconExceptions.ts`
- `src/lib/gameImage.ts`(只抽函数)
- `src/lib/reporting.ts`
- `src/lib/auditActionLabels.ts`
- `src/app/api/admin/reconciliation/exceptions/[id]/note/route.ts`
- `src/app/api/admin/reconciliation/exceptions/[id]/attachments/`(新)
- `src/app/api/admin/reconciliation/exceptions/[id]/route.ts`
- `src/app/admin/reconciliation/exceptions/`(抽屉与类型)
- 限流登记处(照 T4)
- `test/`(**被改源文件的配套既有测试只许加严或随改动同步,不许放宽**,L-172)
- `docs/data-model.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/compliance.md` · `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t33/`
- 全景页「限流 N/M」那一处数字(只在你自己的 worktree 改,主树由指挥官按 D-449 合)

**不碰**:
- `src/app/api/games/image/` · `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/withdrawals.ts` · `src/lib/manualDeposit*.ts` · `src/lib/payout*.ts` · `src/lib/approvals.ts`
- 两份 PRD(指挥官已改完)
- `docs/inventory/` 其余内容
- 本战役 `plan.md`

## 6. 规矩摘要

- **第一步:祖先校验**(L-179)。
  - `git merge-base --is-ancestor <派单提交> HEAD`。
  - 不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>`,再校验一次。
  - 还不通过就停下报告。
- **并行会话四条**(CLAUDE.md「并行会话」):
  - **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。若守卫逼着要改触碰面之外的共享文档(计数类),先停下报告,不要自己改(L-175)。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。
  - `git add` + 校验 + `git commit` 写在同一条命令里;
  - **不 amend,补改追加新提交**;
  - 提交信息用单个 `-m`(L-176)。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。没有 `node_modules` 软链先补(L-163)。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,在回报里列「这次验证把什么维度恒定住了」,逐条判「接受风险 / 装约束」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/multi-tenant-isolation.md`;动 `prisma/` 前读 `prisma/CLAUDE.md`;后台页动手前读 `.claude/rules/admin-design.md`。
  - 业务拒绝抛 `DomainError` 子类;提示文案不写 markdown。
- **证据类存储(L-180)**:任何让附件内容**不经登录与租户校验就能读到**的路径(公开路由、公共缓存头、把内容塞进列表接口)都是本卡要消灭的形态。拿不准就停下问。
- **共享库**:
  - `betting_test` 造的数据只在自己的夹具租户里、用完删掉;
  - **不许写任何无 `tenantId` 的全局单例表**(L-170)。
  - 实机起实例用自己的端口(不要 3000),先探端口;截图前等加载态结束(L-169)。
- 原始日志一律存成 `.log`(已被忽略)。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- **第 ① 段回来**:
  1. 指挥官核表结构(对照 PRD §5)、核删列消费方已清零。
  2. 合入本地 master → `npx prisma generate`。
  3. 两库落库。**删列在有数据的表上会被 `db push` 的数据丢失提示挡住**(值全是 `[]`),`betting` 与 `betting_test` 都用 `prisma migrate diff` 挑出本卡语句,在一个事务里执行。执行前先查两库该列非 `[]` 的行数为 0。
  4. 合并验证目录全量重跑。
  5. 通知子代理做第 ② 段。
- **第 ② 段回来**:
  - 按协议 §8.3 八条核验(T3 档:全量重跑 + 复证 1–2 份;第 8 条逐条对本单第 4 节)。
  - 指挥官另外亲手用 `curl` 验三件事:跨租户 404 · 响应头 · 公开读口读不到。
- 一期关卡 G1 与 PO 走查带上:差错单上传一张截图、点开看、再到操作日志里查到「谁看过」。
