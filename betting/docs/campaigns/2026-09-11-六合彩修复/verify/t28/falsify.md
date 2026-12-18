✓ 基线(未改) → 绿(fail 0) · 恢复逐字节一致:是
✓ 基线(未改)· 真实产出 → 绿(fail 0) · 恢复逐字节一致:是
✓ F1 放回 ** · agentReset(玩家站内信) → 红(fail 2) · 点名「src/lib/agentReset.ts:186」:是 · 恢复逐字节一致:是
✓ F1 放回反引号 · providerVendorSpec(上架页) → 红(fail 2) · 点名「src/lib/providerVendorSpec.ts:154」:是 · 恢复逐字节一致:是
✓ F1 放回 ** · 非目标文件 crossTenantSweeps → 红(fail 1) · 点名「src/lib/crossTenantSweeps.ts:51」:是 · 恢复逐字节一致:是
✓ F2 注释里写 markdown → 不红 → 绿(fail 0) · 恢复逐字节一致:是
✓ F3 登记指向不存在的文件 → 红(fail 2) · 点名「登记的文件 src/lib/llm/prompts/profileSummaryX.ts 不存在」:是 · 恢复逐字节一致:是
✓ F3 登记的那一处已无 markdown → 红(fail 1) · 点名「src/lib/promoSpecDraft.ts [metaLine] 里已经没有 markdown」:是 · 恢复逐字节一致:是
✓ F3 消费方原文找不到 → 红(fail 1) · 点名「找不到「repair = buildRepairMessageX(」:是 · 恢复逐字节一致:是
✓ F3 消费方原文只剩在注释里 → 红(fail 1) · 点名「找不到「repair = buildRepairMessage(」:是 · 恢复逐字节一致:是
✓ F4 扫描面去掉 src/lib → 红(fail 7) · 点名「扫描面里 src/lib/ 只有 0 个文件」:是 · 恢复逐字节一致:是
✓ F5① 放回 ** · 密文自检 → 红(fail 1) · 点名「secretHealthNotice.detail 的产出里有 **」:是 · 恢复逐字节一致:是
✓ F5② 放回 ** · 负余额 → 红(fail 1) · 点名「negativeBalanceAlertText.detail 的产出里有 **」:是 · 恢复逐字节一致:是
✓ F5③ 放回 ** · 无锚入账 → 红(fail 1) · 点名「unanchoredCreditAlertText.detail 的产出里有 **」:是 · 恢复逐字节一致:是
✓ F5④ 放回 ** · 作废后入账 → 红(fail 1) · 点名「voidedRoundCreditNote 的产出里有 **」:是 · 恢复逐字节一致:是
✓ F5①′ 删关键半句 · 密文自检 → 红(fail 1) · 点名「没说出「这些值已经废了」:是 · 恢复逐字节一致:是
✓ F5②′ 删关键半句 · 负余额 → 红(fail 1) · 点名「没说出「去追这笔钱」:是 · 恢复逐字节一致:是
✓ F5③′ 删关键半句 · 无锚入账 → 红(fail 1) · 点名「没说出「钱已照常入账」:是 · 恢复逐字节一致:是
✓ F5④′ 删关键半句 · 奖金兑付后冲正 → 红(fail 1) · 点名「没说出「此前已转为可提现真金」:是 · 恢复逐字节一致:是
✓ F6 接线:raiseBonusLeakFlag 不用文案函数 → 红(fail 1) · 点名「raiseBonusLeakFlag 没把 bonusLeakNote」:是 · 恢复逐字节一致:是
