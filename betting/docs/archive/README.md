# docs/archive · 过程稿归档

> **这里的一切都是历史记录,不是现状。** 现状看 `docs/product-architecture.md`(功能状态唯一来源)
> 与 `docs/inventory/product-status.html`(常驻盘点)。

## 什么会进这里

一次性过程稿:对外部方的通信函 / 回执、专项盘点快照、已完成交接的交接稿、
已被推翻的方案建议。判据是**它的结论已经落进了活文档或代码守卫,只剩「归因凭据」职责**
(证明某个口径是双方确认过的,而不是我方单方面决定的)。

## 规矩

- **只进不改**:归档 = 冻结。要修正结论,在活文档里改,别回来改这里的原文
  (顶部加一条指路横幅可以)。
- 本目录在两道防漂守卫(`docFacts` / `retiredMechanisms`)的**豁免面**里
  (`docs/archive/` 前缀,2026-08-27 加)——所以这里的旧说法、退役机制名不会报红,
  也**没有任何东西替你校验它们还对不对**。按快照读。
- 相对链接以文件**原目录**为准(移动时未逐条改写);带 `docs/` 前缀的引用已更新。

## 目录

| 文件 | 原位置 | 是什么 |
|---|---|---|
| `handover-to-ai-support.md` | docs/ | AI 客服集成:给对方的交接回执(集成已于 2026-08-10~13 交付) |
| `reply-to-ai-support-type-declaration.md` | docs/ | AI 客服:对对方 RFC 的回执(口径已落进 `supportDataShape.ts` 断言) |
| `reply-to-ai-support-field-semantics.md` | docs/ | AI 客服:逐字段对账(已被 `-2` 修正两处,对照面) |
| `reply-to-ai-support-field-semantics-2.md` | docs/ | AI 客服:终稿回执(三条口径全对齐) |
| `ask-ai-support-unknown-fields.md` | docs/ | AI 客服:未知字段处置请求(结局未获对方明确回复,见顶部说明) |
| `support-integration-feedback.md` | docs/ | AI 客服:第三轮反馈(#7 悬浮球结论已被推翻,见顶部横幅) |
| `audit-prompts/` | `~/Documents/AI/betting-saas-audit/`(仓外,2026-09-11 迁入) | 模块盘点**已收口轮次**的事实包与成品提示词(隔离与权限 · 资金第二轮 · 领域事件流 · 归集 · 三方游戏 · 增长与忠诚 + 三份验收提示词 + 六合彩 v1 与 v2.1(第二轮口径,09-11 被 PO 改为按首次盘点而作废)+ 迁移前最后一版骨架 `skeleton-2026-09-10.md`)。**生成那天的快照**,里面的代码现状早已过期 —— 在用的那一份在 `docs/inventory/prompts/` |
| `inventory-2026-08-07-referral.md` | docs/ | 推广返佣专项盘点快照(结论已全部吸收进 `flows.md` 推广返佣章) |
| `design-system/AGENTS.md` | design-system/ | FGG 全站换皮任务书(该路线 2026-08-16 已整体终止,只留首页静态稿) |
| `design-system/HANDOVER.md` | design-system/ | FGG 设计包交接稿(交接已完成) |
| `design-system/REACT-GUIDE.md` | design-system/ | FGG React 封装方案建议(本仓库未采用,实际走 `fgg-split.mjs` + 静态复刻) |
