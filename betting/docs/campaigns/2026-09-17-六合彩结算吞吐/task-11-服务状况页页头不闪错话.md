# T11 · 服务状况页页头加载前不闪错话:按哪种读者说话由服务端页面直接定

> 战役「六合彩结算吞吐与可续跑」第 11 单(**B 档**:三个文件、同一层(后台页面 + 组件),不碰资金、不跨层)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`。落实的裁决:**D-314**(PO 2026-09-18「页头收口前修」)。上游:T10(`c1e53c43`,PRD `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md`)。
> **从 master 起分支**(`f26cb7c6` 或更新),在自己的 worktree 里干活。

## 1. 背景

T10 让服务状况页的页头按三种读者说不同的话(平台 · 自托管实例的租户 · 中心托管的租户)。但读者是从接口数据 `d` 里推出来的(`d.scope` / `d.selfHosted`),数据回来之前 `d` 为空,三元式落进兜底分支 —— **中心托管租户那句**。于是实例租户和平台打开页面时,页头先闪一两秒「本租户相关服务的运行状态,以及与本租户相关的定时任务(数字只算本租户)」,再换成对的那句。指挥官在 `:3931` 实例形态实机时读到过(D-314)。

## 2. 范围 + 明确不做

### 做
- 读者由**服务端页面**告诉组件,不等接口:
  - `src/app/admin/services/page.tsx`(租户侧)与 `src/app/platform/services/page.tsx`(平台侧)各自知道自己是哪一侧;部署形态服务端也知道(`src/lib/deploymentMode.ts` 的 `isInstanceMode()`,与 `serviceHealth` 用的是同一个开关 `DEPLOYMENT_MODE`)。
  - 把「读者」作为 prop 传给 `ServicesClient`,页头文案只看这个 prop。形状你定(例:`audience: 'platform' | 'instance' | 'central'`),回报里写「我选了 X,因为 Y」。
- 同一组件里其余按读者分支的地方(定时任务卡标题、卡右侧说明、「调度器没有在运行」横幅的条件,约 `ServicesClient.tsx:361-372`)**一起改成读同一个 prop**,别留一半读 prop、一半读 `d` —— 两套判定并存正是这次的病根。数据里的 `d.selfHosted` 可以留着给别的消费方,但页面文案不再读它。
- 守卫:钉住「页头文案不依赖接口数据」—— 例如页头那段不许出现 `d?.` / `d.`,以及两侧 page 各自传了读者 prop(两侧各一条断言,别合成一条)。用 `test/sliceAt.ts` 的 `regionFrom`,锚点取不到要报错,过滤注释行。

### 明确不做
- 不改任何文案措辞(三句页头原样搬);不改接口、不改 `serviceHealth`、不改定时任务数据。
- 不碰 `docs/CHANGELOG.md`(指挥官写)、`prisma/`。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | 上面三个文件的改动 + 守卫(新测试文件或并进 `test/tenantCronVisibility.test.ts`,你定) |
| 2 | 实机记录 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t11/实机记录.md`;证伪留档 `verify/t11/*.log`(不 `git add -f`) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | — |
| 新增 / 改业务流程 | ❌ | — |
| 新增模块 / 新文件落点 | ❌ | 不新建 `src/lib` 文件 |
| 新增功能 / 阶段推进 | ❌ | — |
| 新增 / 改后台页面 | ✅ | 实机(§4) |
| 新 npm 脚本 / 运维动作 / env | ❌ | — |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `f26cb7c6`,指挥官核过)

```
$ sed -n 275,279p src/app/admin/services/ServicesClient.tsx
<AdminPageHeader title="服务状况" desc={d?.scope === 'platform' ? "常驻进程与全部…" : d?.selfHosted ? "本实例常驻服务与全部…" : "本租户相关服务的运行状态,以及与本租户相关的定时任务(数字只算本租户)…"} />
$ cat src/app/admin/services/page.tsx      → pageGuard('dashboard.view', { side: 'tenant' }); return <ServicesClient />;
$ cat src/app/platform/services/page.tsx   → pageGuard('dashboard.view', { side: 'platform' }); return <ServicesClient />;
$ grep -n "export function isInstanceMode" src/lib/deploymentMode.ts   → 14
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 守卫写完先证伪:页头改回读 `d?.selfHosted` → 必红,报错点名页头。

### 行为
- [ ] 三种读者的页头在**首次渲染**(接口数据回来之前)就是对的那句。
- [ ] 定时任务卡标题 / 右侧说明 / 横幅条件与页头读同一个 prop。
- [ ] 既有 `test/tenantCronVisibility.test.ts` 等 T10 守卫仍绿。

### 实机(做法见 `docs/operations.md`「后台页面的实机验收」;自己的端口,别用 3000 / 3931;连 `betting_test`)
- [ ] 实例形态(`DEPLOYMENT_MODE=instance`)租户页、中心托管租户页、中心托管平台页各打开一次,**在数据回来之前**读一次页头(例:禁用网络请求或拦截 `/api/admin/services`,或在页面加载后立即读 DOM),三者都是对的那句;数据回来后仍是那句。
- [ ] 1350 宽:页头与下方内容的间距与改前一致,页面不横滚;定时任务卡各列列宽、`scroll.x` 与横滚、行高与改前一致(附数字);零 console 报错(在 `next dev` 上看)。
- [ ] 会话按 operations.md 程序化铸,用完按前缀删;造的数据用完删,回查 0 残留。可复用 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/t10-live-fixture.ts`(`setup` / `--clean`,runner 照 `t10-run.mjs` 复制一份改 worktree 名)。**注意**:指挥官此刻可能在 `:3931` 用同一个夹具给 PO 做走查 —— 那套夹具的租户 slug 固定(`t10-live-a` / `t10-live-b`),**你另起前缀**(复制一份夹具改 slug / 邮箱 / 快照键),别和指挥官的数据撞。

### 证伪(每份报错点名被拆的那一项,≥ 3 份)
- [ ] 页头改回读 `d?.selfHosted` → 守卫红。
- [ ] 租户侧 page 不传读者 prop → 守卫红(点名租户侧)。
- [ ] 平台侧 page 不传读者 prop → 守卫红(点名平台侧)。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。
- [ ] 合入清单六条逐条写一句(第 6 条:这次正是把「两套判定并存」收成一套)。

## 5. 文件触碰面

- 写:`src/app/admin/services/ServicesClient.tsx` · `src/app/admin/services/page.tsx` · `src/app/platform/services/page.tsx` · `test/` 下守卫 · `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t11/`
- **不碰** `src/lib/`、`src/app/api/`、`prisma/`、`docs/CHANGELOG.md`、`docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md` 与 `verify/t10/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **`git add` + 校验暂存区 + `git commit` 写在同一条命令里**(纪律 ②ᶠ)。
- 守卫红了三不许一必须(纪律 ②ᵈ)。
- 后台页规矩见 `.claude/rules/admin-design.md`;文案不写 markdown。
- **共享库**:`betting_test` 是共用的,造的数据用完删掉;不许清空任何全局表(L-141)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;合入后指挥官在 PO 走查的实例上重开页面,首读页头给 PO 看。
