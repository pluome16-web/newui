# PRD · 接入 AI 客服(档一):挂上去、认得出人、替换掉旧联系方式

## 元信息

- 日期:2026-08-10
- 状态:**定稿**(2026-08-10 用户审毕,§7 两条红线冲突已拍板放行,落成 ADR-38;该 ADR 定稿时误记为 36 与密码找回撞号,2026-08-10 当日勘误为 38)
- 对端项目:`ai-support`(`/Users/luckin/Documents/AI/ai-support`,独立仓库、独立数据库)
- 本期改动范围:**全部在 betting-saas**。ai-support 侧零代码改动,只需人工建租户 + 登记域名白名单。
- 用户 2026-08-10 已拍板四条:① 只做档一 ② 租户人工开户、配置手填 ③ 凭条带三组字段 ④ 旧「客服联系方式」直接替换掉

---

## 0. 关联与复用(防「另起一套」)

### 0.1 ai-support 侧已经做完、本期直接用的东西

逐项对着 ai-support 的真实代码核过,不是照抄它的 roadmap:

| 能力 | 落点(ai-support 仓库) | 本期怎么用 |
|---|---|---|
| widget loader(悬浮球 + 未读角标 + iframe 面板) | `public/widget.js`(不经打包的静态文件) | 玩家端 layout 注入一行 script |
| 面板与聊天 UI | `src/app/embed/[tenantSlug]/` + `ChatWidget.tsx` | 不碰 |
| 身份凭条签名口径 | `src/lib/auth/endUserToken.ts` | 我方按同一算法签,**不复制它的代码,照它的口径自己实现**(跨仓库共享代码违反 ADR-02) |
| 自定义身份字段 | 同上的 `attrs`,`MAX_ATTRS=12` / 键 32 字符 / 值 200 字符 | 本期五个字段全部走这里 |
| 域名白名单 + iframe CSP | `Tenant.config.allowedOrigins` + `src/middleware.ts` | 每个品牌域名要在 ai-support 后台登记,**否则 widget 直接被拒** |
| 匿名访客会话 | 已支持(不调 `identify` 即匿名) | 未登录页(找回密码页)靠它 |
| 公开接入文档 | `/developers` | 联调时对照,不重复写一份 |

### 0.2 betting-saas 侧已有、本期复用不新造的东西

| 需求 | 复用什么 | 不新造什么 |
|---|---|---|
| 密钥加密存储 | `src/lib/secretBox.ts`(AES-256-GCM,`CUSTODY_ENC_KEY`) | 不新增加密模块、不新增环境变量 |
| 租户 config 安全写入 | `src/lib/tenant.ts` 的唯一安全写入口(审查 #224 立的) | 不做「读-改-写整包」 |
| 接口限流 | `src/lib/rateLimit.ts` | 不新造桶 |
| 配置清单单一事实源 | `src/lib/deploymentConfig.ts` + 部署指南页 | 不在页面里手写一段说明 |
| 出站地址闸(防 SSRF) | LLM 批次 A 已建的出站地址校验 | 不新写一套 https/内网判定 |

### 0.3 明确不做(non-goals)

- 档二(webhook 回调进后台角标 / 360 抽屉看客服会话)—— 下一轮
  > **⚠️ 2026-08-11 勘误:这一档已决定永久不做(ADR-41),运营在 ai-support 平台看会话。**
  > 并且注意:后来交付的「只读数据 API」在立项时占用了「档二」这个名字(见下一行原本的档三),
  > 所以清单上的「档二已完成」指的是**那一档**,不是这一行。本行只留作历史,不是待办。
- 档三(betting-saas 开只读数据 API,ai-support 注册成对话工具)—— 独立立项,要先出 ADR
- 档四(知识库自动同步)—— 卡在 ai-support「对外只读、不开写入」的既定范围上,要它先出 ADR
- ai-support 租户自动开通接口
- 客服相关的任何数据落 betting-saas 库(本期 betting-saas **不存任何会话/消息**)

---

## 1. 背景与问题

betting-saas 的「客服」目前是**一个字符串**:租户在后台填一个 Telegram / 网址 / 邮箱(`Tenant.config.supportContact`),玩家端四处渲染成一个可点链接:

| # | 位置 | 文件 |
|---|---|---|
| 1 | 充值页「该品牌暂未开放加密货币充值」 | `src/components/wallet/DepositForm.tsx` |
| 2 | 资料页「生日已设置,如需修改」 | `src/components/account/ProfileForm.tsx` |
| 3 | 找回密码页(**未登录页**,自己一套渲染,不走 context) | `src/app/forgot-password/ForgotClient.tsx` |
| 4 | 生日接口的错误文案(**服务端拼的字符串**) | `src/app/api/account/profile/route.ts:71` |

没有对话、没有工单、没有留存、没有转人工。产品架构里「⑥ AI 自动化客服」标 ❌,并写明**它真正的前置是「在线客服本身也没有」**。ai-support 补的正是这个前置。

**这一档要达成的事**:玩家在站内任意页面点右下角悬浮球就能提问,AI 用租户自己的知识库回答并给出处,答不上转人工;客服在 ai-support 工作台接待时,**一眼看得到这是谁**(编号、VIP 等级、注册天数、余额档位、最近充值状态、有没有待审提现),而不是面对一个匿名访客。

---

## 2. 目标与非目标

**目标**

1. 租户配好三项参数后,玩家端出现客服入口;没配就一个字都不出现(不留半开状态)。
2. 已登录玩家进入客服时被认出来,客服侧看到的是**编号 + 五个派生字段**。
3. 未登录玩家(找回密码页、登录前)也能用客服,以匿名身份。
4. 玩家在本站登出时,客服会话跟着切断,下一个人不会接着用上一个人的会话。
5. 旧的 `supportContact` 整体退役:配置项、服务层两个函数、展示组件、四处渲染点全部清掉。

**非目标**

- 不在 betting-saas 侧渲染任何聊天 UI(那是 ai-support 的 iframe)
- 不做客服工作台、不做工单流转(在 ai-support 里)
- 不把客服会话数据同步回 betting-saas
- 不做 SSO 或跨站 cookie(用一次性凭条,ai-support 侧已是内存态凭据方案)

---

## 3. 功能与规则

### 3.1 租户配置面(租户后台 · 系统配置新增一个「客服接入」块)

四项,存 `Tenant.config.supportIntegration`:

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `enabled` | boolean | 是 | 总开关。关掉 = 玩家端零注入 |
| `origin` | string | 是 | 客服系统地址,**仅 https**(本机联调允许 `http://127.0.0.1:*`,判定与出站地址闸同一套) |
| `slug` | string | 是 | ai-support 的租户 **slug**,给 widget 的 `data-tenant` |
| `tenantId` | string | 是 | ai-support 的租户 **id**,写进凭条 payload |
| `secret` | string | 是 | 接入密钥,`secretBox` 加密存储,**只写不回显** |

> **⚠️ `slug` 和 `tenantId` 是两个不同的值,不是一回事。**
> 核过 ai-support 的真实代码:`buildWidgetSnippet` 用 slug(`data-tenant="xxx"`),
> 而 `endUserToken` 的 payload 里是 `tenantId: string`(cuid)。填反了的症状是
> **widget 能弹出来、但每次 identify 都被拒**,而且浏览器控制台之外没有任何信号。
> 配置面上这两项要分开标注、各写一句「在 ai-support 后台哪里拿」。

行为约束:

- **四项配齐才算开通**。少任何一项 → 视为未开通,玩家端零注入,后台该块显示明确警告(照抄邮件配置页「未配齐时的明确警告」形态)。
- `secret` 走 write-only:GET 只返回 `secretConfigured: boolean`,PATCH 传空串表示不改。
- 配置变更写审计(照 `custody` 配置的既有形态),`meta` 不落密钥、不落完整地址。

### 3.2 玩家端注入(`src/app/layout.tsx`)

只在**玩家外壳内**注入 —— 后台 `/admin` 与三方游戏 iframe `/play/*` 走既有的 `isBare` 分支,天然不注入。这与行为 beacon 的既有边界一致,不新立规矩。

注入两段:

1. 占位队列(必须在 loader 之前):`window.AiSupport = window.AiSupport || { q: [] }` 加四个方法的排队垫片。**没有它,我们的 identify 调用会在 async loader 到位前丢掉**——ai-support 的接入文档把这个列为已知坑之一。
2. `<script src="{origin}/widget.js" data-tenant="{slug}" async>`

未开通时:两段都不输出,不输出空 script、不输出注释。

### 3.3 换凭条接口 `POST /api/account/support-token`

- **必须是 POST,不能是 GET。** 凭条一次性(ai-support 侧消费 `jti`),GET 会被浏览器/代理预取,预取一次就把凭条烧掉了,表现为玩家真正点开客服时提示身份无效。
- `requireUser()`;未登录直接 401(前端据此走匿名分支,不报错)。
- 租户未开通 → 404(不是 500,不是空 200)。
- 限流:走既有 `rateLimit`,按 `userId` 维度。这个接口每次进页都会调,不限流等于给自己开了个签名机。
- 返回 `{ token, expiresAt }`。TTL 取 **5 分钟**(ai-support 默认 10 分钟、上限 1 小时;我方取更短的一档,前端每次进页现取,没有缓存需求)。

payload 组装严格按 ai-support 口径:

```
{ tenantId, userId, name?, attrs?, exp, jti }
→ base64url(JSON) + "." + hex(HMAC_SHA256(secret, base64url串))
```

**对 base64 串整体签名**,不是字段拼接 —— 拼接口径有歧义,这一点 ai-support 的注释里专门写过是 Rev.2 修正过的。

### 3.4 出站字段构建器 `src/lib/supportAttrs.ts`(新,纯层)

**这是本 PRD 的承重件,不是一个格式化辅助函数。**

它的形态照抄 `src/lib/llm/redact.ts` 的 `playerContext`:**产出类型里根本没有敏感字段,调用方传不进去**。理由与 ADR-30 完全一样 —— 出口形态扫描只能抓正则认得出的东西,「张三」是不是姓名正则永远认不出来,所以主闸只能是构建器。

凭条**主字段**(不在 attrs 里,是 ai-support token payload 的一级字段):

| 字段 | 取值 | ADR-30 状态 |
|---|---|---|
| `userId` | `User.id` | ⚠️ **ADR-38 显式例外**(原文禁止真实 ID 出站) |
| `name` | `User.displayName ?? User.username` | ⚠️ **ADR-38 显式例外**,且是**自由文本**(玩家自己填,可能含真名/手机号) |

`attrs` 产出类型(全部为字符串,因为 ai-support 的 `attrs` 只收字符串):

| 键 | 例值 | 来源 | ADR-30 状态 |
|---|---|---|---|
| `vip` | `V3` | `User.vipLevel` | ✅ 已白名单(`vipLevel`) |
| `regDays` | `137` | `now - createdAt` 取整到天 | ✅ 已白名单(`tenureDays`,「区间性质的派生量,不是注册时间戳」) |
| `balanceBand` | `1000–10000 USD` | 余额落档,**不给精确值** | ✅ 同 `valueBand` 的档位性质 |
| `lastDeposit` | `3 天前成功` / `从未充值` / `处理中` | 固定模板 + 数字 | ✅ 判据同 `churnFactors`(「固定模板 + 数字,调用方改不了模板」) |
| `pendingWithdraw` | `有 1 笔待审核` / `无` | 固定模板 + 数字 | ✅ 同上 |

余额档位(5 档,纯函数 + 单测钉边界):`0` / `< 100 USD` / `100–1000 USD` / `1000–10000 USD` / `≥ 10000 USD`。

**类型上传不进去的字段**(与 `RawPlayer` 同款注释纪律):邮箱、手机、Telegram、生日、国家、IP、设备指纹、充值地址、链上交易号、**精确余额**、**`User.tags`**。

> 昵称/用户名**不在 attrs 里**,它走 payload 的 `name` 一级字段(见上表),
> 由 ADR-38 显式放行。构建器只管 attrs,别把 `name` 也塞进来 —— 两处放行的
> 依据不同,混在一起下一个人就分不清哪些是例外、哪些是白名单。

> `User.tags` 单独点名:它是运营在后台**手打的自由文本**,可能出现「张三的小号」「催过款 138xxxx」。
> ADR-30 为它专门留了一条断言,本期照搬。

### 3.5 登出与身份切换

- 玩家登出时调 `window.AiSupport.logout()`。
- **登出的落点必须是唯一的那一处**。本项目在「一个视觉元素三处各写一遍」上栽过(客服联系方式组件的注释里记着),登出如果散在几个按钮里,漏一处的表现是「换账号登录后客服还认成上一个人」——而每一处单看都写得对。
- 若同一浏览器换了账号:进页时重新签凭条并 `identify()`,ai-support 侧按 `userId` 判定为不同人。

### 3.6 旧「客服联系方式」退役(用户 2026-08-10 定:直接替换)

**删**:

- `Tenant.config.supportContact` 字段(不留兼容读)
- `src/lib/tenant.ts` 的 `tenantSupportContact()` / `supportContactHref()`
- `src/components/aurora/SupportContact.tsx` 整个组件与 `SupportContactProvider`
- `src/app/admin/settings/SettingsForm.tsx` 的输入框
- `deploymentConfig.ts` 的 `supportContact` 条目

**改**(四处渲染点,改成指向悬浮球):

| # | 改成 |
|---|---|
| 1 充值页 | 「该品牌暂未开放加密货币充值,点右下角客服按钮咨询。」 |
| 2 资料页 | 「生日已设置,如需修改请点右下角客服按钮。」 |
| 3 找回密码页 | 同上口径。**这是未登录页,靠 ai-support 的匿名访客能力**;widget 在此页仍要注入 |
| 4 生日接口错误文案(服务端字符串) | 「生日已设置,如需修改请联系在线客服。」——**不再拼任何联系方式** |

**这一步的直接后果,写在这里而不是藏起来**:租户没开通客服接入时,玩家端**一个客服入口都没有**。这是「直接替换」的必然结果,不是缺陷。对冲手段有两条,都要做:

1. `deploymentConfig.ts` 新增一条 `supportIntegration`,`owner: tenant`、`required: true`,`impact` 写明「不配 = 玩家在充值失败、生日锁定、忘记密码三个场景下完全找不到人」。部署指南页会因此显示未完成。
2. 租户后台该块未配齐时常驻警示。

---

## 4. 验收标准

按「一条一个可观察事实」写,实机在 `betting_test` 上走:

**配置面**
1. 四项任一为空 → 玩家端页面源码里搜不到 `widget.js`、搜不到 `AiSupport`
2. 配齐并启用 → 玩家端出现悬浮球;`GET` 配置接口的响应体里**搜不到密钥明文**
3. 关掉总开关 → 悬浮球消失,页面零注入

**身份**
4. 未登录访问找回密码页 → 悬浮球在,能发消息,ai-support 工作台显示「匿名访客」
5. 登录后进任意页 → ai-support 工作台显示**该玩家编号**,身份卡上五个字段齐全且值正确
6. 同一凭条用两次 → 第二次被 ai-support 拒(一次性生效)
7. 凭条过期(手工把 exp 调到过去)→ 被拒
8. 用**错误的密钥**签 → 被拒(证明验签真的在做,不是形同虚设)
9. 把配置里的 `slug` 和 `tenantId` 对调 → widget 弹得出但 identify 被拒(**这条是为了让踩坑时有已知症状可比对**)

**红线**
10. `supportAttrs.ts` 的产出对象序列化后,**不含**邮箱/手机/地址/生日/精确余额/`tags` 形态的任何内容 —— 钉**字段白名单**而不是黑名单(新增字段默认不许,除非进白名单)
11. 结构守卫:`supportAttrs.ts` 是 attrs 的**唯一构建口**,`/api/account/support-token` 路由里不许出现手拼 attrs 对象的写法

**隔离**
12. A 租户域名下的页面,注入的 slug/tenantId 是 A 的;换 B 域名访问得到 B 的(经 `resolveTenant`,不信任何前端传参)
13. A 租户玩家的凭条用 B 租户的密钥验签 → 不通过

**退役**
14. 全仓搜 `supportContact` / `SupportContactProvider` → 0 处(测试与文档除外,且文档要同步改)
15. 四处渲染点的新文案实机可见,且**不再出现任何联系方式字符串**

**登出**
16. 登出后再登另一个账号 → 客服侧显示的是新账号的编号(不是上一个人)

---

## 5. 影响模块 / 改动点

| 层 | 改动 |
|---|---|
| schema | **无迁移**。配置进 `Tenant.config` jsonb;betting-saas 不存任何客服数据 |
| 纯层 | **新** `src/lib/supportAttrs.ts`(白名单构建器 + 余额分档 + 三条固定模板)+ 单测 |
| 服务层 | **新** `src/lib/supportIntegration.ts`(配置读写 / 密钥加解密 / 凭条签发 / 开通判定 `isSupportEnabled`);`src/lib/tenant.ts` 删两个函数 |
| API | **新** `POST /api/account/support-token`;`/api/admin/tenant`(或系统配置的对应路由)增配置块读写;`/api/account/profile` 的生日错误文案改 |
| 页面 | `src/app/layout.tsx` 注入两段 + 删 `SupportContactProvider`;后台系统配置新增「客服接入」块;`DepositForm` / `ProfileForm` / `ForgotClient` 三处文案;登出落点加 `logout()` |
| 组件 | **删** `src/components/aurora/SupportContact.tsx` |
| 配置清单 | `deploymentConfig.ts`:删 `supportContact`,新增 `supportIntegration`(`required: true`) |
| 守卫 | ① attrs 白名单断言(字段白名单式)② `supportAttrs` 唯一构建口的结构守卫 ③ 签名口径对拍(自签 → 用 ai-support 的验签算法复算,固定测试向量)④ 「`supportContact` 名字不许再出现」的退役守卫(照 #400 的既有形态) |
| 文档 | `product-architecture.md`(⑨ 通知与客服块 + ⑥ 的前置状态改写)、`integrations.md`(新增 ai-support 一节)、`flows.md`(新增「玩家进客服」链路)、`deployment-config.md`(生成)、`decisions.md`(新 ADR,见 §7)、`CHANGELOG.md`、`docs/inventory/product-status.html` |

**跨仓库的一条纪律**:签名口径在两个仓库里各有一份实现。守卫里的**固定测试向量**(固定密钥 + 固定 payload → 期望签名)是它们唯一的对拍点;ai-support 侧若改了口径而我方不知道,只有这条会红。测试向量的值直接取 ai-support `integrationSnippet.test.ts` 的同一组。

---

## 6. 数据 / 隐私 / 合规

- betting-saas **不落任何客服会话数据**。所有对话存在 ai-support 库里,由它的保留期策略管。
- 出站的只有:一次性凭条(内含编号 + 五个派生字段)。凭条 5 分钟过期、一次性、经 HTTPS。
- 密钥只在服务端解密,永不出后端;前端拿到的只有已签好的凭条。
- ai-support 是**强制 BYOK**(租户自填模型密钥),所以 attrs 最终发往**租户自己选的模型服务商**。这一句要写进租户后台的配置块,与 ai-support 自己在图片开关旁写的那句同款。
- 跨租户绝不合并:凭条的租户身份来自 `resolveTenant`(域名/会话),不来自任何前端参数。

---

## 7. 红线冲突:已拍板放行(ADR-38)

**ADR-30(AI 数据红线,2026-08-02)原文写着:**

> | 玩家标识 | ⚠️ 仅窗口内代号 `player_1`,**真实 ID 与用户名不出站** |
> | 姓名/证件/生日/邮箱/手机/Telegram | ❌ |

而本 PRD 要把**真实玩家编号 + 昵称**送进 ai-support,且它们会进它的 LLM 上下文(ai-support 侧有 `wrapUserAttributes` 围栏包着,但确实进 prompt)。这是对已拍板红线的正面突破。

**2026-08-10 用户逐条知情后拍板:两项都放行**,落成 **ADR-38**(`docs/decisions.md`),ADR-30 原文已加回指。

范围界定(避免看起来比实际严重):

- 五个 attrs 字段**逐条对照 ADR-30 都是已放行或同型的**:VIP 等级、账龄天数本来就在白名单;余额档位与 `valueBand` 同性质;两条状态文案与 `churnFactors`「固定模板 + 数字」判据一致。**它们不构成突破。**
- 真正的例外只有两项,都在凭条的一级字段上:`userId`(真实编号)与 `name`(昵称/用户名)。
- **例外只覆盖 AI 客服这一条链路。** 画像摘要与 AI 建活动照旧只走 `playerContext` / `txContext`,一个字段都不放宽。

**代价要如实记着,不许淡化**:昵称是玩家自己填的**自由文本**,可能含真名、手机号、Telegram。ADR-30 里那句「哪天放了自由文本进来,那句判断就不再成立」自此**在客服链路上生效** —— 这条链路上的红线拦截不能再当成「我方 bug」处理。已写进 ADR-38 与 ADR-30 的回指块。

---

## 8. 风险与回滚

| 风险 | 处置 |
|---|---|
| 域名白名单没在 ai-support 登记 → widget 静默不出现 | 联调清单第一条就是它;配置块里写明「还要去 ai-support 后台登记本站域名」 |
| `slug` / `tenantId` 填反 | 配置面分开标注 + 验收标准第 9 条把症状写成已知形态 |
| widget 脚本拖慢玩家端首屏 | `async` 加载;它是 ai-support 那边不经打包的静态 loader,且全程 try/catch 包住不连累宿主站点(已核过它的实现) |
| ai-support 服务挂了 | 悬浮球出不来,玩家端其余功能不受影响(loader 自己吞异常)。**但此时玩家没有任何客服入口** —— 这是「直接替换」的既定代价,已在 §3.6 写明 |
| 凭条接口被刷 | 限流 + 一次性 + 5 分钟 TTL;凭条泄露的爆炸半径 = 冒充一个玩家进客服聊天,拿不到钱也拿不到数据 |
| 回滚 | 关掉租户配置的总开关即可,零注入、零残留。代码回滚是纯删除(本期无 schema 迁移、无数据写入) |

---

## 9. 交付批次

每批做完就实机验收,不攒到最后:

- **A · 纯层 + 服务层**:`supportAttrs.ts`(含余额分档与三条模板)+ `supportIntegration.ts`(配置/加解密/签发)+ 单测 + 签名口径对拍向量
- **B · 配置面**:后台「客服接入」块 + 读写接口 + 审计 + `deploymentConfig` 登记(配置入口与读它的代码同批,不留假配置面)
- **C · 玩家端接线**:layout 注入 + `/api/account/support-token` + 登出唯一落点
- **D · 旧联系方式退役**:删五处 + 改四处文案 + 退役守卫
- **E · 收口**:守卫证伪 + 全量回归 + 文档同步 + 实机验收(玩家端匿名/登录两条路径 + 后台配置页)

---

## 10. 定稿前自查(4 面)

**① 有没有把别处已有的东西又造了一遍?**
密钥加密、限流、租户 config 写入口、出站地址闸、配置清单、审计 —— 六项全部复用既有,新增只有两个纯服务文件。聊天 UI 一行都没写(在 ai-support 的 iframe 里)。

**② 改动点是不是按真实代码核的,不是凭记忆?**
四处 `supportContact` 渲染点、两个 tenant 辅助函数、组件文件、后台输入框、`deploymentConfig` 第 184 行的条目,全部实际 grep 过并逐个列在 §5。`slug ≠ tenantId` 这条是读 ai-support 的 `integrationSnippet.ts` 与 `endUserToken.ts` 比对出来的,不是推测。

**③ 有没有「配了但不生效」或「生效了但配不了」的半边?**
配置面(B 批)与读它的代码(C 批)是相邻批次;`deploymentConfig` 登记与配置块同批。总开关关掉 = 真的零注入,不是隐藏按钮。

**④ 有没有把一个已拍板的决定悄悄改掉?**
有,且没有悄悄改:§7 的 ADR-30 冲突单独成章发给用户,2026-08-10 拍板放行后落成 ADR-38,
ADR-30 原文同步加了回指与「自由文本前提自此在客服链路上失效」的说明。**没有先做别的批次把它拖成既成事实。**

---

## 11. 待办出口

本 PRD 定稿时**没有悬而未决项**。后续档位(二/三/四)的入口在 §0.3,各自独立立项。
