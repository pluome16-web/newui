# X3 · 接口层回归补跑 + 修过时的测试数据(B 档 · T1)

> 执行者:新子代理。只动 E2E 脚本,不改 `src/`。

## 1. 背景

独立验收没跑 `npm run test:rewards` 的 HTTP 层(要正式构建)。指挥官补跑:正式构建成功,进程内步骤全过,HTTP 层红在「审批闸接线行为用例 HTTP E2E」,后面的步骤因此没跑到。

取证:
- `scripts/e2e-approval-wiring-http.ts:290` 造的周期键是 `2026-W19`;产品只产出、只认 `W:YYYY-MM-DD~YYYY-MM-DD`(`src/lib/cashbackPeriods.ts:133` `periodBoundsOfKey`)。
- 认不出就拒发是 X17b 的裁决(`src/lib/promoApplicationExec.ts:38`,D-724 Q5 fail-closed),产品是对的,测试数据过时。

## 2. 范围 + 明确不做

**做:**
- 用产品自己的 `previousPeriodTz`(按该夹具租户的时区)造周期键,不手写格式。每次造的申请单仍要互不冲突。
- 查同类:其余 E2E 脚本里还有没有手写的、产品不认的周期键,一并改。
- 跑完 HTTP 层全部步骤。再遇到红:测试数据或环境过时的,修;怀疑是产品问题的,停下来报,不许改断言绕过。

**不做:** 改 `src/`;放宽任何断言;跳过任何步骤;重跑已经绿的进程内步骤。

## 3. 交付物

- 改好的 E2E 脚本。
- `docs/campaigns/2026-12-24-v2-features/verify/X3/summary.md`:HTTP 层步骤逐条结果。

### 文档回写

- `docs/CHANGELOG.md` 一条。其余不适用:没有产品行为变化。

## 4. 完成判据

**T1**。

0. **先证明测量工具是对的**:改之前先在这份构建上单跑一次,复现同一条红,再动手。
1. 「审批闸接线行为用例」三态全过,连跑两遍。
2. HTTP 层每一步都跑过,步骤数与 `scripts/test-rewards.mjs` 的 `httpSteps` 长度相等,由脚本数出来,不手数。
3. 证伪 1 份:把 `applicationWindowRefusal` 改成恒拒,这条 E2E 必须红在「活动发放审核」那一项;改的是临时副本,还原后复跑绿。HTTP 层证伪需要重新构建;嫌贵可改成直接调函数证,写明做法。
4. 三绿:`npm run typecheck` · `npm test`(基线 10366 条)· `npm run docs:check`,末行 `EXIT=0`。

## 5. 文件触碰面

- 改:`scripts/e2e-*.ts`(只限第 2 节两类)· `docs/CHANGELOG.md`(自己那一条)· `docs/campaigns/2026-12-24-v2-features/verify/X3/`
- **不碰**:`src/**` · `prisma/**` · `test/**` · `plan.md` · 其余一切

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。外部域名请求全部拦掉。
- 实机端口 3101(聚合器固定端口);只停自己起的进程。文档与共用表只加自己的行,不重排。
- 动手前读 `.claude/rules/{change-discipline,money-and-ledger}.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1)。
