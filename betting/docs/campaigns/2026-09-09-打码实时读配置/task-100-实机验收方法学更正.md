# T100 · 更正一条会让所有人白验的规矩 + 两处小勘误

> **独立小单**。来源:T99 全后台扫描的**方法学发现**(比它查出的缺陷重要得多)。
> 🔴 **硬前置**:**开工前确认分支 `claude/affectionate-margulis-35dc4a` 已合进 `master`**(`git merge-base --is-ancestor 8896392 master`)。**没合就先等** —— 本单第 2、3 条会碰到那条分支改过的文件。

## 1. 背景 —— 现在这条规矩会让人白验

`docs/operations.md`「后台页面的实机验收」与 `.claude/rules/change-discipline.md`「渲染 = 不看也知道」那一行,都写着这个意思:

> 生产构建下**只留一个压缩错误码(#418/#423)**,页面看起来完全正常,**只有打开控制台才看得见**。

**这句话对「结构/文本类」水合不匹配是真的,对「属性类」是假的 —— 而属性类在生产上是「一个字都不打」。**

**取证(指挥官独立复核过,你也自己跑一遍)**:
```
grep -o 'did not match' node_modules/react-dom/cjs/react-dom.production.min.js | wc -l   → 0
grep -o 'did not match' node_modules/react-dom/cjs/react-dom.development.js    | wc -l   → 2
grep -n NODE_ENV node_modules/rc-util/lib/warning.js                                     → 两个出口都锁在非生产
```

React 生产版遇到**属性类**不匹配是**默默把属性改对**,不报不重画;antd 弃用告警与 `useForm 未连接` 同理,全是 dev-only。

**T99 差点栽在这上面**:它先用**生产构建**扫了 62 页,只出 1 条 —— 「干净得可疑」,是它去证伪(把外壳那条修复临时摘掉再扫)才发现**生产版一条都不报**。而引发那一整单的外壳缺陷(`Prop className did not match`)**正是属性类,从来没在生产上出现过**。

🔴 **后果**:下一个人照现在这句话去**生产实例**上扫控制台,会看到全绿、以为验过了 —— 而**一整类缺陷对他是不可见的**。

## 2. 范围 + 明确不做

### 做
1. **更正那条规矩**(`operations.md` + `change-discipline.md`)。
2. 场馆弹窗那一行 `useEffect` → layout effect。
3. `ACCEPTED` 里一句写错的理由。

### 明确不做
- **不改任何检测逻辑 / 守卫的判定**,只改**说法**与那一行 effect。
- **不迁 `addonAfter`**(PO 已定不做,保持登记)。
- 不碰在途战役的文件(`docs/CHANGELOG.md` / `docs/roadmap.md` / `prisma/schema.prisma` 等可能仍有别人在写)。

## 3. 交付物

### 3.1 【第一优先】更正那条规矩

两处都要改,**而且要说清「哪一类在生产上看得见、哪一类看不见」**,不能只写一句「要用 dev」:

| 类别 | 生产构建 | 开发构建 |
|---|---|---|
| **结构 / 文本**不匹配 | **有** —— 压缩错误码 #418/#423 | 有,带完整信息 |
| **属性**(className / style 等)不匹配 | **一个字都不打**(React 默默改对) | `Prop 'X' did not match` |
| antd 弃用告警 · `useForm 未连接` 等库告警 | **一个字都不打** | 有 |

**因此**:「后台页改完打开浏览器确认零 console 报错」这条验收**必须在 `next dev` 上做**;在生产实例上扫只能证明「没有结构类问题」。

⚠️ **按仓库勘误约定**:同一行带「**勘误**」二字,**说明与状态标记分行**(扫描声明的守卫会滤掉带这两个字的行;挤在一行会让整行被滤掉)。**不要删掉旧说法** —— 删了下一个人不知道旧的错在哪。

⚠️ `change-discipline.md` 那一行很长且承重,**只在它里面补一条勘误,别重写整行**。

### 3.1b 【收口复盘补】把一条**待查项**登进 roadmap

⚠️ **这一条是战役收口复盘查出来的「登记了归宿而没兑现」** —— 本来说好由 T04 登记,而我给 T04 的派单里**根本没写这条**,于是它没被登。补在这里。

`.claude/rules/frontend-aurora.md` 里有一句更强的说法:

> 两边算出不同结果 = React **丢弃服务端 HTML、整棵在客户端重渲染**

**而 T99 实测:属性类不匹配 React 18 只警告、不重画**(证据是那个 `screen-xl` 类从头到尾没进过 DOM)。

🔴 **但这是待查项,不是待改项** —— 那句话对**结构/文本类**大概率是对的,要改得先拿到 React 那一侧的确证(哪些档会触发 `onRecoverableError` / 整树重画)。**本单不改 `frontend-aurora.md`**,只把它登进 `docs/roadmap.md` 任务池,写清:
- 现状:规范里是更强的说法;实测属性类只警告;
- 要做的是**查证再定**,不是照 T99 的实测直接改(T99 验的是「有没有报错」,不是「有没有重画」);
- 来源:战役「打码实时读配置」收口复盘。

### 3.2 场馆弹窗那一行

`src/app/admin/venues/VenuesClient.tsx:838` 的回填用的是普通 `useEffect` —— 普通 effect 在**绘制之后**才跑,点「编辑」会**闪一帧空的「展示名」**。它是除 Banner 外唯一回填**真实数据**的弹窗,所以闪的是真内容。

改成 `useIsomorphicLayoutEffect`(T99/T03 已建的那个别名,`src/components/admin/isomorphicLayoutEffect.ts`)。

⚠️ **`test/adminFormRefill.test.ts` 里有一条守卫反向钉着 `VenuesClient`**(「它是四处里唯一一开始就写对的,别被人统一掉」)。改完那条守卫可能要跟着调 —— **调的方向是收紧,不许放松**。

### 3.3 `ACCEPTED` 里那句错话

`test/adminAntdDeprecations.test.ts` 的 `ACCEPTED` 注释写着「挂在 `Input` 上的那几处没有被弃用」,而**实测 `/admin/reconciliation` 打出的原文就是 `[antd: Input] addonBefore is deprecated`**。

**只改那句理由**,不改 PO 定的「不迁」结论。⚠️ 同样按勘误约定留痕。

## 4. 完成判据

- [ ] 两份文档都更正了,**说清三类各自在生产/开发下的可见性**(不是只写「用 dev」)。
- [ ] 带「勘误」二字且**说明与状态标记分行**;**旧说法留痕未删**。
- [ ] `VenuesClient` 那一行已改;**它那条反向守卫仍在且是收紧的方向**。
- [ ] `ACCEPTED` 那句理由已更正,**「不迁」的结论没变**。
- [ ] **roadmap 已登记那条待查项**(§3.1b),写清「查证再定,不是照实测直接改」。
- [ ] **零业务逻辑改动**(除那一行 effect),`git show --stat` 自证。
- [ ] `npm run typecheck` · `npm test` · `npm run docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。
      已知:别条战役的台账守卫在**已提交状态**上有 2 条红、主树绿 —— **那不是你的**。
- [ ] **实机(可选但推荐)**:在 `next dev` 上打开场馆页点一次「编辑」,确认不再闪空框。

## 5. 文件触碰面
```
docs/operations.md · .claude/rules/change-discipline.md
src/app/admin/venues/VenuesClient.tsx(一行)
test/adminAntdDeprecations.test.ts(一句注释)· test/adminFormRefill.test.ts(可能)
```
⚠️ 触碰面是指挥官查的,不是全部。**差异当场说。**

## 6. 规矩摘要
① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与 commit 同一条命令**;commit 前 `git diff --cached --stat` 逐条确认。
② **不要跑 `npm run build`**;若起 dev 实例,`next dev` 会往 `tsconfig.json` 加一行,收尾**只摘自己那一行**(那里有别人的残留,**别顺手清**)。
③ 实机只连 **`betting_test`**;⚠️ 第一步拿需要鉴权的接口探状态码(cookie 不按端口隔离)。
④ 主树上常有多个会话在写,**不认识的路径不碰**。
⑤ 开工与收尾各跑一次 `ls node_modules | wc -l`。

## 7. 验收方式
指挥官逐条打开文件核 + 自己跑一遍那三条 grep 确认取证仍然成立。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. **两份文档改前改后原文**;3. 那条反向守卫你怎么调的、为什么是收紧;4. 触碰面差异;5. 依赖目录两次计数;6. **自曝**。
