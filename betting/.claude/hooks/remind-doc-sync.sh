#!/usr/bin/env bash
# PostToolUse hook · 改了关键文件时提醒"同步对应文档"(非阻塞)。
# 在 .claude/settings.json 用 matcher "Edit|Write" 注册(见 README/对话中的注册块)。
# 读工具输入 JSON 的 file_path,命中关键路径就把提醒作为上下文喂回对话。
# 配合 CLAUDE.md 的 Workflow(改动前先读文档)一起用。

input="$(cat)"
path="$(printf '%s' "$input" | grep -o '"file_path"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 | sed 's/.*:[[:space:]]*"//; s/"$//')" || true
[ -z "${path:-}" ] && exit 0

remind=""
case "$path" in
  */prisma/schema.prisma)
    remind="改了数据模型 → generate + 双库 db push;同步 docs/data-model.md、docs/architecture.md、docs/CHANGELOG.md。" ;;
  */src/lib/permissions.ts)
    remind="改了权限 → 连带菜单/角色模板/TENANT_ONLY/枚举;见 docs/change-map.md。" ;;
  */src/lib/deposits.ts|*/src/lib/withdrawals.ts|*/src/lib/ledger.ts|*/src/lib/rates.ts)
    remind="改了资金/账本逻辑 → 同步 docs/flows.md 与 .claude/rules/money-and-ledger.md。" ;;
  */src/lib/bonus.ts|*/src/lib/campaigns.ts|*/src/lib/promoCodes.ts|*/src/lib/cashback.ts|*/src/lib/checkin.ts)
    remind="改了营销/奖金 → 同步 docs/marketing.md、docs/flows.md、docs/product-architecture.md(状态)。" ;;
  */src/lib/tenant.ts|*/src/lib/adminScope.ts|*/src/lib/adminSession.ts|*/src/lib/adminHost.ts)
    remind="改了租户隔离/后台权限 → 同步 .claude/rules/multi-tenant-isolation.md 与 docs/decisions.md。" ;;
  */src/integrations/*)
    remind="改了三方适配 → 同步 docs/integrations.md(桩→真实清单/现状)。" ;;
  */src/lib/*.ts)
    remind="改了业务服务 → 必要时同步 docs/modules.md / flows.md;新功能更新 docs/product-architecture.md + CHANGELOG。" ;;
esac
[ -z "$remind" ] && exit 0

printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"📄 文档同步提醒:%s 见 CLAUDE.md 的 Workflow / Doc Maintenance。"}}\n' "$remind"
exit 0
