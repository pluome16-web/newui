#!/usr/bin/env bash
# CI 装依赖:`npm ci` + **缓存损坏自愈**。五个工作流共用这一份。
#
# ── 为什么需要它(2026-09-19 实撞)────────────────────────────────────────────
# 那次 `checks` 红在 `npm ERR! code EINTEGRITY` —— npm 缓存里某个包的校验和对不上。
# 代码侧完全无辜:当时把远端的 package.json 与 package-lock.json 拉出来实跑
# `npm ci --dry-run`,409 个包一次通过;那次推的净改动里**零个依赖文件**。
#
# **真正要命的是它不会自愈**:这台 runner 的工作区在两次运行之间是留着的
# (deploy.yml 注释里实测过 `checkout` 耗时 0 秒,`~/.npm` 本来就在)——
# 所以坏掉的缓存条目也留着,**之后每一次推都会红在同一个地方**,
# 而表现是「代码没问题但发不出去」,很容易被读成代码坏了。
#
# ── 为什么是「先试后清」而不是每次都清 ────────────────────────────────────
# `npm cache clean --force` 会让下一次 `npm ci` 全量走网络。deploy.yml 实测
# `npm ci` 只要 13 秒(缓存命中),每次都清等于为一个偶发故障天天付钱。
# 所以正常路径一个字不变,只在**真失败时**清一次重试 —— 失败是罕见事件,
# 多花的那一次全量下载可以接受。
#
# ⚠️ 重试时**去掉 `--prefer-offline`**:缓存刚被清空,再"优先离线"就是自相矛盾。
set -uo pipefail

if npm ci --prefer-offline --no-audit --no-fund; then
  exit 0
fi

echo "::warning::npm ci 失败 —— 清 npm 缓存后重试一次(EINTEGRITY 等缓存损坏在这台 runner 上不会自愈)"
npm cache clean --force
npm ci --no-audit --no-fund
