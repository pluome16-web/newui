# task-02 · 唯一写入口 + 取值层(换源核心)

## 1. 背景

见 task-01 §1。task-01 已建好表 `ProviderIntegration` 与纯模块 `providerIntegrationSpec.ts`。
**你这一单造的是全项目唯一能读写它的那个模块** —— 后面四张单(三家换源 / 开局闸 / 调度器 / 后台页)
全部只调你导出的函数,不许各自 `prisma.providerIntegration.*`。

本项目 2026-09-01 刚为「整包 jsonb 互相覆盖」栽过一次(资金盘点 #2):
调用方在锁外读出子对象、改一格、再把整个对象传进去写,同一顶层键内部互相覆盖,零报错。
**所以本单的写入口收回调,不收整包。**

必读:PRD §3.2(取值四条硬口径)· `src/lib/tenant.ts` 的 `updateTenantConfig`(**照抄这个形状**)·
`src/lib/llm/config.ts`(后台配密钥的样板)· `src/lib/secretBox.ts`(全项目唯一入库加密出口)·
`src/lib/gameLimits.ts`(同步取值 + TTL 缓存 + 写时失效的范式)。

## 2. 范围 + 明确不做

**范围**:新建 `src/lib/providerIntegration.ts` 一个文件,含写入口 · 取值层 · 缓存 · 自愈导入。

**明确不做**
- 不改 `src/integrations/`(那是 task-03)· 不改 `games.ts` / `providerGames.ts`(task-04)·
  不改 `scheduler.ts`(task-05)· 不建后台页与接口(task-06)
- **不新增第二种加密** —— 一律经 `secretBox`
- 不做密钥轮换界面(战役非目标)

## 3. 交付物

`src/lib/providerIntegration.ts`,必须导出:

1. **`updateProviderIntegration(provider, patch, operator)`** —— 唯一写入口
   - 事务内 `SELECT … FOR UPDATE` 锁行,**读也在锁内**;`patch` 是**回调**,拿到的是锁内刚读出来的值
   - 密钥字段经 `secretBox` 加密后入 jsonb;非密钥项明文
   - **同一事务里**调 `catalogCache.bumpCatalogCacheInTx` —— 不然关掉开关后游戏还在大厅挂十秒以上
   - 写审计(`src/lib/audit.ts`),**审计内容不含密钥**
   - 写完让进程内缓存失效
2. **取值函数**(签名对调用方一个字不改,只换来源;三家现有取值函数全是同步的,所以换源是安全的)
   - 进程内 Map 缓存 + **5 秒 TTL** + 写入时失效
3. **`providerEnabled(provider)`** —— 给 task-04 的开局闸与玩家口径 SQL 用
4. **视图函数** —— 给 task-06 的 GET 用:返回四态 + 非密钥项明文 + 密钥项「已配置(最后更新时间)+ 掩码」

**四条硬口径(PRD §3.2,逐条都要能被守卫或单测钉住)**

1. **fail-closed。** 配置读不出来(库不可达 / 解密失败 / 未配置)时,「配没配」一律返回 false ——
   回调拒、启动拒。**绝不 fail-open**:回调面若在读不出密钥时放行,等于任何人都能伪造派彩。
2. **不许有任何「取不到就用别的」的兜底。** 凭据类取值出现 `||` 一律视为缺陷 ——
   兜底的那个值必然不是调用方以为的那个。
3. **首次读取时自愈导入。** 库里没有这一行时,从 env 导入一次并把 `configSource` 标成
   `env-migrated`,写一条审计;**之后再不读 env**。`enabled` 取「必填项齐全」(与迁移前行为一致)。
   > 这不构成双源 —— 只在「行不存在」这一个瞬间发生一次。
   > 它存在的理由:新代码只读库,而迁移脚本不是数据库同步的一部分 →
   > 代码上线到有人跑迁移之间,**三家必然全部关闭**。
4. **缓存里存明文密钥是有意的取舍**,写在注释里:每笔回调都解密一次会把 AES 解密放进热路径;
   进程内存里的明文与 `process.env` 里的明文是同一个暴露面。
   ⚠️ 代价明写:**多实例下换密钥后最长 5 秒可能有实例仍用旧密钥签名 → 间歇性签名失败。**

**服务器总闸**:env `PROVIDER_FORCE_OFF`(逗号分隔收三家)。**只能关不能开**,所以不构成双源。
判定用 task-01 的 `integrationState`,不在本文件另写一份。

## 4. 完成判据(= 验收考纲)

- [ ] `prisma.providerIntegration` 在全仓**只出现在本文件里**(`grep -rn "providerIntegration\." src/ | grep prisma`)
- [ ] 写入口收**回调**不收整包;事务内先 `FOR UPDATE` 再读,读写都在锁内
- [ ] 写入路径调了 `bumpCatalogCacheInTx`,且**在同一事务里**
- [ ] 密钥经 `secretBox` 加密;**视图函数的返回值里 grep 不到明文密钥**
- [ ] 四态判定调 task-01 的 `integrationState`,本文件里**没有第二份四档字面量**
- [ ] 单测:fail-closed 三种失败态(库不可达 / 解密失败 / 未配置)各一条,断言都返回「未配置」
- [ ] 单测:自愈导入 —— 空库 + 有 env → 首次读取后行存在且 `configSource='env-migrated'`;
      **第二次读取不再碰 env**(把 env 清空后第二次仍拿得到值)
- [ ] 缓存:写入后**下一次**读取就是新值(不用等 5 秒)
- [ ] `CUSTODY_ENC_KEY` 未设置时抛的是**人话**,不是底层异常
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/lib/providerIntegration.ts`(新)· `test/`(新增本单的单测文件)

**可与本单并行的**:无(后面四张单全依赖你导出的签名)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**当前另有一条在途未提交的线(玩家端搜索/游戏厅),这七个文件一律不碰**:
`src/app/globals.css` · `src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `src/lib/CLAUDE.md`(资金/认证红线)
- `.claude/rules/money-and-ledger.md` —— **三把密钥都能动钱**:它们同时用于校验对方打进来的
  钱包回调,泄露即意味着他人可伪造派彩给自己加钱
- `.claude/rules/multi-tenant-isolation.md` —— 本表是**平台级**(无 `tenantId`),
  所以要在 `src/lib/crossTenantSweeps.ts` 或守卫豁免里写清「它为什么不带租户条件」
- `.claude/rules/change-discipline.md`

**绝不**:把密钥写进代码、种子或提交。

## 7. 验收方式

- **自验**:第 4 节逐条,结果贴进回复
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
- 本单**无须浏览器实机**
