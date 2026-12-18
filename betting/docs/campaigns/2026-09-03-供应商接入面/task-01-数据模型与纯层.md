# task-01 · 数据模型 + 纯层判定与出站分类表

> ## ⚠️ 追加(2026-09-04,PO 加了一条要求 —— 本单已派出,请把这一段读完再继续)
>
> PO 追加:**「以后新增的游戏厂商也需要统一配置和维护」**,已折进 PRD v3 §3.7。
> 对本单的影响**只有一条,但是硬的**:
>
> **你造的两张登记表(`PROVIDER_FIELDS` 与 `OUTBOUND_CLASS`)不许硬编码三家,
> 必须从 `providerGames.ts` 的 `*_PROVIDER` 常量动态枚举再逐个查表** ——
> 接第四家时漏登记要**自己叫**。
>
> 照抄 `test/providerCapabilities.test.ts:43` 那条守卫的形状:
> ```
> const src = readFileSync('src/lib/providerGames.ts', 'utf8');
> const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
> assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
> for (const p of consts) { /* 逐个查表,不许写成 some */ }
> ```
> **两条不能省**:① **前置断言**防扫描面塌了空转;② **逐个 `for` 各断言一次**,
> 不许 `some` —— 合并的那一刻,守卫守的就从「每一家」变成了「还剩至少一家」。
>
> 判据见第 4 节最后两条(已同步追加)。


## 1. 背景

三家游戏供应商(Pragmatic Play / cryptogame / EliteHubz)的接入凭据今天只写在服务器 `.env` 里。
已实测的后果:本机 `.env` 一个 `ELITEHUBZ_*` 都没有,而平台目录里有该供应商 2341 款游戏、
租户还上架了 222 款给玩家 —— 玩家点任何一款都报 `Failed to parse URL from /api/sm/services/start`
这句英文底层异常,而租户后台显示一切正常。

本战役把三家凭据搬进平台后台,并给每家一个连接开关。**你这一单是地基**:建表 + 把所有判定
抽进一个无 IO 的纯模块,后面所有单都从它取判定,不再各写一遍。

必读:`docs/prd/2026-09-03-provider-integration-console.md`(**已获 PO 批准**,§3.1 是本单的规格)。

## 2. 范围 + 明确不做

**范围**
- `prisma/schema.prisma` 新增模型 `ProviderIntegration`(**纯加表**,不动任何既有模型)
- 新建 `src/lib/providerIntegrationSpec.ts`:**无 IO、无 `server-only`** 的纯模块
- 新建 `test/providerIntegrationSpec.test.ts`

**明确不做**
- 不写任何读写数据库的代码(那是 task-02)
- 不动 `src/integrations/`、不动 `scheduler.ts`、不动后台页
- 不新建通用键值表 —— 开关要能进玩家口径目录的 SQL 过滤条件,KV 里塞 JSON 会逼出第二种解析方式

## 3. 交付物

| 文件 | 内容 |
|---|---|
| `prisma/schema.prisma` | `model ProviderIntegration`,字段见下 |
| `src/lib/providerIntegrationSpec.ts` | 字段清单 · 必填判定 · 四态判定 · 掩码 · **出站分类表** |
| `test/providerIntegrationSpec.test.ts` | 逐条喂真实数据形状跑的单测 |

**模型字段**(PRD §3.1;`provider` 为主键):

| 字段 | 说明 |
|---|---|
| `provider` | 主键。取值与 `src/lib/providerCapabilities.ts` 的 `PROVIDER_CAPS` 键**完全一致** |
| `enabled` | 平台连接开关。**默认 false** —— 新部署 fail-closed,不会「没配却在卖」 |
| `config` | jsonb。非密钥项明文、密钥项存密文(加密由 task-02 做,本单只定形状) |
| `disabledReason` | 关闭原因,取值来自 `src/lib/gameStateSpec.ts` 的 `DISABLE_REASONS` 四档 |
| `configSource` | `'admin'` \| `'env-migrated'`,标记这一行是人工配的还是自愈导入的 |
| `lastCheckAt` / `lastCheckOk` / `lastCheckDetail` | 最近一次「测试连接」的结果 |
| `updatedAt` / `updatedBy` | 留痕 |

**纯模块必须导出**(判定必须能喂真实数据跑单测,不许只是常量):
1. `PROVIDER_FIELDS` —— 三家各自的字段清单,每项标 `secret: boolean` 与 `required: boolean`
2. `missingRequired(provider, config)` → 缺的必填项名数组
3. `integrationState(...)` → 四态之一:`enabled` / `disabled` / `unconfigured` / `forced-off`
   (`forced-off` = 被服务器总闸 env `PROVIDER_FORCE_OFF` 逗号分隔命中;**优先级最高**)
4. `maskSecret(value)` —— 掩码,**不泄露长度以外的信息**
5. **`OUTBOUND_CLASS`** —— 出站分类表,见下

**出站分类表**(PRD §3.4 最重要的一节)。判据一句话:
> **它结清的是已经发生的历史,还是在促成新的一局?** 前者继续,后者停。

我方已实查的 6 条相关定时任务(`grep -nE "key: '(cryptogame|elitehubz)" src/lib/scheduler.ts`):
`cryptogame-order-pull` · `elitehubz-catalog-sync` · `cryptogame-orphan-sweep` ·
`cryptogame-status-probe` · `cryptogame-game-sync` · `cryptogame-daily-statement`

**你必须逐条打开那个 job 的函数体读一遍再归类,不许照抄我这份**(我给的是起点不是答案)。
起点:玩法侧(停)= 两个目录同步 + 拨测;结清侧(继续)= 注单拉取 · 孤儿扣款自愈 · 日对账单。
⚠️ **归错的代价不对称**:把结清侧误判成玩法侧 = 断掉财务对账(要人工补)+ 玩家被扣的钱一直挂着没人退;
反过来只是多跑几次无用出站。**拿不准就归结清侧。**

## 4. 完成判据(= 验收考纲)

- [ ] `npx prisma generate` 通过;`betting` 与 `betting_test` **两库都 `db push`** 通过
- [ ] 纯加表:`git diff prisma/schema.prisma` 里**没有任何既有模型的字段被改或删**
- [ ] `src/lib/providerIntegrationSpec.ts` 顶部**没有** `import 'server-only'`、没有任何 IO
      (理由:带 `server-only` 的文件在 `tsx --test` 下 import 会让整个测试文件中止 → 写了也是零执行)
- [ ] 单测覆盖:四态各一条(含逐个必填项缺失)· 三家各自必填项集合 · 掩码 ·
      **出站分类表逐条断言**(6 条 job 每条一句「它属哪侧、为什么」)
- [ ] 一条断言:`PROVIDER_FIELDS` 的键集 **等于** `PROVIDER_CAPS` 的键集(两表不许漂)
- [ ] `disabledReason` 的取值来源是 `gameStateSpec.DISABLE_REASONS`,**不是自己写一份四档字面量**
- [ ] `npm run typecheck && npm test` 绿;`npm run docs:check` 绿
- [ ] `docs/data-model.md` 的 AUTO 块经 `npm run docs:sync` 重生成(不手写计数)
- [ ] **(2026-09-04 追加)** `PROVIDER_FIELDS` 与 `OUTBOUND_CLASS` 的守卫**从 `*_PROVIDER`
      常量动态枚举**,带前置断言,**逐个 `for` 断言不用 `some`**
- [ ] **(2026-09-04 追加)证伪**:往 `providerGames.ts` 加一个假的
      `export const FOURTH_PROVIDER = 'fourth'`、**不做任何其它登记** → 本单的守卫必须红,
      且报错说得出**缺的是哪张表**。把命令与红的输出贴进回复

## 5. 文件触碰面

`prisma/schema.prisma` · `src/lib/providerIntegrationSpec.ts`(新)· `test/providerIntegrationSpec.test.ts`(新)· `docs/data-model.md`(AUTO 块)

**本单期间没有别的单在派** —— 它动 schema,不与任何任务并行。

## 6. 规矩摘要

**并行会话(同一工作树常有多个会话在写)**
- 提交只 `git add` 自己动过的路径;**禁 `git add -A` / `git add .`**。不认识的路径不碰
- 当前**另有一条在途未提交的线**(玩家端搜索/游戏厅):`src/app/globals.css` ·
  `src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
  `src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`
  —— **这七个文件一律不碰**
- 报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**
- Stop hook 的文档漂移常来自别人在途的未提交文件 —— 那种不修也不 `docs:sync`

**本单涉及的敏感目录 rule(动手前读)**
- `prisma/CLAUDE.md`(schema/迁移红线)
- `.claude/rules/change-discipline.md` —— 尤其「知识必须落到会红的东西上」与「写完守卫立刻证伪」
- `.claude/rules/money-and-ledger.md` —— 本单不碰钱,但出站分类表归错会断对账,按资金件的谨慎度做

**绝不**:重置或对 `betting`(生产库)跑破坏性迁移。

## 7. 验收方式

- **自验**:本单第 4 节逐条,你自己跑一遍并把结果贴进回复
- **第三方验收**:战役收口时另开干净会话走 `docs/review-protocol.md`,考纲就是第 4 节
- 本单**无须浏览器实机**(没有渲染层产出)
