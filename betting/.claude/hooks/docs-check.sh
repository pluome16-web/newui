#!/usr/bin/env bash
# Stop hook · 收尾时校验「可推导事实」文档块是否与代码一致(非阻塞提醒)。
# 若漂移,把提醒作为上下文喂回,便于顺手 `npm run docs:sync` 重生成并提交。
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
out="$(node docs/docs-check.mjs 2>&1)" && exit 0
printf '{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":"📄 文档漂移:清单块与代码不一致。运行 `npm run docs:sync` 重生成 docs/data-model.md + docs/modules.md 的 AUTO 块并提交。详情:%s"}}\n' "$(printf '%s' "$out" | tr '\n' ' ' | sed 's/"/\\"/g')"
exit 0
