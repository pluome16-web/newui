# ---- deps ----
FROM node:20-alpine AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat openssl
COPY package.json package-lock.json* ./
RUN npm install

# ---- builder ----
FROM node:20-alpine AS builder
WORKDIR /app
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
# 直接 next build,绕过 `npm run build` 的 prebuild —— prebuild 只生成**文档**(部署指南 /
# 部署配置 / docs 清单块),运行时与 next build 都不需要。(2026-09-24 前它第一步还要 python3 +
# openpyxl 生成功能清单 Excel,alpine 没 python3 照跑会失败;那一步已随功能清单删除。)
# 版本号:CI 用 `--build-arg APP_VERSION=<短提交号>` 传进来(`.dockerignore` 排除了 `.git`,
# 容器里取不到提交号)。生成 `.build-info.json`,`/api/health` 运行时读它回报版本 ——
# 运维靠它确认「线上跑的是不是刚发的那个提交」。
ARG APP_VERSION=""
RUN APP_VERSION="$APP_VERSION" ./node_modules/.bin/tsx scripts/gen-build-info.ts

# 构建时的类型检查:CI 部署链上跳过(2026-09-20)。
# **判据是这个 build-arg,不是"一律跳过"** —— CI 的链是 checks → db → deploy 且 fail-closed,
# `checks` 里刚跑过一次类型检查(22 秒),类型不过根本走不到这里;而 `next build` 自己
# 那一遍要 **66 秒**(整个构建 220 秒)。同一件事做两遍,第二遍纯属白烧。
# 不传这个 arg 时照常查 —— 本地 `docker build`、别的实例、任何没有前置闸的地方都不受影响。
ARG CI_TYPECHECKED=""
RUN CI_TYPECHECKED="$CI_TYPECHECKED" npx next build

# 出款签名器打成单文件(连同 ethers)。standalone 输出只追踪 Next 用到的包,不带 ethers,
# 而运行段不装 npm 依赖 —— 2026-09-30 PO 在 worker 机器上直接跑 `npm run payout:signer`
# 撞的就是「找不到 ethers」。演示环境 wcc 的签名器由 scripts/fly-worker.mjs 拉起(ADR-55)。
RUN npm run build:signer

# ---- runner ----
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache openssl
RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

# Next.js standalone output
# `public/` 目前是空的(只有 .gitkeep),但**必须存在** —— 2026-08-03 查出:
# 仓库里根本没有这个目录,而下面这行会让 `docker compose up --build` 直接失败,
# 同时 operations.md 写着这条命令能一把拉起来。删掉这行也不对:以后往 public/ 放
# 静态资源时,镜像会**静默地**不带它们(页面 404,而构建照样绿)。
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Prisma needs the schema + engine + client at runtime for migrations/seed
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma

# 调度器 worker 进程要跑 scripts/worker.mjs(平台唯一定时心跳),
# standalone 输出不含 scripts/,单独带上。worker.mjs 自身无第三方依赖。
COPY --from=builder /app/scripts ./scripts
# 打包后的出款签名器(见 builder 段 build:signer)。**这行 COPY 同时是一道硬闸**:
# 打包那步被删掉,构建当场失败,而不是产出一个签名器起不来的镜像。
COPY --from=builder /app/dist-signer ./dist-signer

# 版本号文件 + 运行时环境变量。
# **这行 COPY 同时是一道硬闸**:上面那步生成被删掉的话,构建会**当场失败**,
# 而不是静默产出一个永远回报 `unknown` 的镜像(后者没有任何信号)。
COPY --from=builder /app/.build-info.json ./
# 自托管实例向中心上报版本读的是 `APP_VERSION`(api/internal/report),与上面同一个值 ——
# 不设的话那条上报一直是 null。
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION

USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "server.js"]
