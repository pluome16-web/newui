# T13 · 「接口静默丢字段」全仓分诊(只读)

> 战役「六合彩修复」第 13 单(B 档 · 只读分诊,不改任何产品代码)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(PO 2026-09-11 批)。落实的裁决:**D-155**(本战役只修六合彩那一处,另派只读分诊,真缺陷进 roadmap)。
> **从 master 起分支**(`ca52716e` 或更新),在自己的 worktree 里干活。

## 1. 背景

zod 的 `z.object()` **默认剥掉没声明的键**,不报错、不警告。于是「类型里有这个字段、接口的 zod 没声明它」时,
运营在后台改了、界面显示改了、保存返回成功 —— **值被静默丢弃**。

这一类问题已经出现两次:
- **2026-08-06**:租户配置里提现白名单等三个键没进 PUT 的 zod,两道防盗提币的闸一直是关的。当时装了结构守卫,
  但**只覆盖租户配置那一个类型**(`test/loginAlert.test.ts:349`)。
- **2026-09-11 六合彩盘点 #1**:期次赔率接口的 zod 没声明「单选项接单上限」,运营配了上限,每一期实际都不封顶。
  本战役 T01 修这一处。

同一形态第二次出现,按项目规矩要升级成机器判据;但**通用的「任意类型 ↔ zod」守卫做不出来**(判不了哪个类型对应哪个 schema)。
所以先做一次**只读分诊**:全仓还有几处、哪些是真缺陷、后果多大 —— 真缺陷逐条进 roadmap,本战役不修。

## 2. 范围 + 明确不做

- **扫描面**:`src/app/api/**` 下所有**写入类**接口(POST / PUT / PATCH)里的 `z.object(...)`,找出它**校验完的数据最终落到哪个类型 / 哪个存储字段**,
  比对「那个类型 / 那份存储里有、zod 里没声明」的键。重点看:
  - 整包写 JSON 配置的(`Tenant.config`、各类 `*Config` 表的 json 列)—— 丢一个键 = 那个开关永远是默认值;
  - 同一个类型被**两个以上接口**写的(六合彩就是配置接口声明了、期次接口没声明)。
- 方法你定(脚本 + 人工复核,或纯人工)。若写扫描脚本:放 `scripts/`,**只读**,不接进任何测试 —— 它是一次性分诊工具,不是守卫。
- **每一条**给出:落点(文件:行)· 缺的键 · 判定(真缺陷 / 有意剥掉 / 误报)· 真缺陷的后果(业务语言:运营改什么不生效)· 有意的写出依据(注释 / 裁决 / 另有写入方)。
- 真缺陷在 `docs/roadmap.md` 任务池**加一行**指向分诊件(一行,不在 roadmap 里抄清单)。

### 明确不做
- **不修任何一处**(D-155);不改 `src/`、不改 `test/`;
- 不装守卫(通用判据做不出来,这是本单存在的前提;你若在分诊中发现某一类**能**做成可靠的机器判据,写进分诊件的建议节,不要自己装);
- 六合彩期次赔率那一处(盘点 #1)**要列入分诊件**(它是校准样本),但标「T01 在修」,不另进 roadmap;
- 不写 `docs/CHANGELOG.md`(D-169)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `docs/inventory/audit-2026-09-11-zod静默剥键-分诊.md`(新;逐条编号、含判定与后果;**定稿即冻结**) |
| 2 | `scripts/scan-zod-strip.mjs`(可选,新,只读) |
| 3 | `docs/roadmap.md` 任务池一行 |
| 4 | 扫描原始输出:大于 300 KiB 的留本机 `.log`、**不 `git add -f`**;进 git 的是分诊件里的摘要(命令、退出码、条数、sha256 —— `docs/review-protocol.md` §10) |

本单不碰 `src/`,不需要文档回写表;写的文档只有上面两份。

### 取证(master `ca52716e`,2026-09-11,指挥官逐条核过)

```
① 扫描面规模(粗扫,供你校准)
$ grep -rln "z\.object(" src/app/api | wc -l
      96
$ grep -rn "z\.object(" src/app/api | wc -l
     176
   (这是「含 z.object 的接口文件 / 出现次数」,不区分读写、不区分嵌套 —— 你的扫描面数字与它不同是正常的,但要能解释差在哪)

② 已知实例 1(盘点 #1,T01 修之前一直在)
$ sed -n 24,29p 'src/app/api/admin/lottery/draws/[id]/route.ts'
  plays: z.record(z.object({
    enabled: z.boolean(),
    odds: z.record(z.number().int().min(0)),
    minCents: z.number().int().min(0),
    maxCents: z.number().int().min(0),            ← 没有 maxOptionCents
  })).optional(),
$ sed -n 104,105p src/app/api/admin/lottery/route.ts
    maxCents: z.number().int().min(0),
    maxOptionCents: z.number().int().min(0).optional(),   ← 配置接口有
$ sed -n 111p src/lib/lottery.ts
export async function setDrawOdds(tenantId: string, drawId: string, plays: unknown): Promise<void> {

③ 已知实例 2(2026-08-06,已修,守卫只覆盖这一个类型)
$ sed -n 349,356p test/loginAlert.test.ts
test('**租户配置的 zod 声明必须覆盖 Config 类型的每一个键**(少一个 = 静默丢弃)', () => {
  // 2026-08-06 实撞:`withdrawal` 的 zod 少声明了 whitelistOnly / addressCooldownHours /
  // resetCooldownHours 三个键,而 **zod 默认剥掉未声明的键** …
```

## 4. 完成判据

- [ ] **先证明测量工具是对的**(量测类任务必含,协议 §3 第 4 条):
  - 你的方法必须**找得到已知实例 1**(`draws/[id]` 的 `maxOptionCents`)—— 找不到就说明方法漏,别往下做;
  - 用一个**构造的样例**(临时文件,不提交,或写在脚本自带的自检里):一个类型有 3 个键、zod 只声明 2 个 → 必须报出第 3 个;
  - **扫描面不许塌**:报出「扫了多少个写入接口」,给**下限**(写入接口不会少于 30 个,扫到 0 或个位数 = 扫描面塌了,先修工具);
  - 你报的扫描面数字与取证 ① 的 96 / 176 **对不上时要先解释**差在哪(读接口、嵌套、非 JSON 写入……)。
- [ ] 分诊件逐条编号,每条四项齐(落点 · 缺的键 · 判定 · 后果或依据);**判定为「有意」的每条都有依据**,拿不准的单列一节「拿不准」,不许默认归「有意」。
- [ ] 分诊件开头一句话结论(业务语言:还有几处运营改了不生效、最严重的是哪一处)。
- [ ] `docs/roadmap.md` 加的那一行指向分诊件,写明「真缺陷 N 处,逐条见分诊件」—— N 取自分诊件,别手抄第二份清单。
- [ ] 不改任何 `src/` / `test/`:`git show --stat` 只有 §5 列的路径。

## 5. 文件触碰面

```
docs/inventory/audit-2026-09-11-zod静默剥键-分诊.md   (新)
scripts/scan-zod-strip.mjs                          (可选,新,只读)
docs/roadmap.md                                     (任务池一行)
```
**只读**:`src/`(只 grep 取证)。**不碰** `test/`、`docs/inventory/` 下别人的文件(那里有另一个会话未提交的返佣盘点件)、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- docs/inventory/ docs/roadmap.md scripts/`。
  `docs/inventory/` 下现在有别的会话未提交的文件(返佣盘点、游戏接入完成度等)—— **一个都不碰**,只新增你自己那一份。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**:`docs/roadmap.md` 若在途,把那一行写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;不跑 `npm run build` / `prisma generate` / `db push`;**不连任何数据库**(纯源码分诊)。
- 判绿只认退出码;扫描结果「0 条」时先怀疑工具(见 §4 第一条)。

### 提交
```
T13 「接口静默丢字段」全仓分诊(只读):分诊件 + roadmap 一行
```

## 7. 验收方式

- 指挥官核:分诊件存在且逐条四项齐 · 已知实例 1 在列 · 构造样例与扫描面下限的证据在分诊件里 · 抽 3 条「有意」复核依据 · `git show --stat` 不出 §5。
- **回报固定五段**:① 做了什么 ② 物证(扫描命令与 `EXIT=`;条数;构造样例的结果)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  回报第一句声明档位(B)与理由。
