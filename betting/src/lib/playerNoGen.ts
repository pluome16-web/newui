import crypto from 'node:crypto';
import { playerNoFrom } from './playerNoSpec';

/**
 * 玩家编号的**生成**(不查库)。口径在 `playerNoSpec.ts`,分配与重试在 `playerNo.ts`。
 *
 * ── 为什么单独一个文件(2026-08-29)────────────────────────────────────────
 * 三个调用方对「能 import 什么」的要求互相冲突:
 *   · 注册路由 / 回填脚本 → 走 `playerNo.ts`(它带 `server-only` + prisma,做分配与重试)
 *   · **`prisma/seed.ts`** → 用自己的 `PrismaClient`,不该被拖进 `src/lib/prisma`
 *     那条引用链(会开出第二个连接池,而它只是想要一个随机数)
 *
 * 于是把「纯生成」这一段拆出来:**无 `server-only`、无 prisma**,只依赖 crypto 与口径层。
 * 拆的价值不在省一次 import,在于**生成规则仍然只有一处** ——
 * seed 自己写一份随机数的话,库里会混着两种形态的号,而没人看得出来
 * (与回填脚本共用 `ensurePlayerNo` 是同一条理由)。
 *
 * ⚠️ 本文件含 `node:crypto`,**客户端组件不许引它**(浏览器打不进 node: 内置模块,
 * 真构建会直接失败 —— 2026-08-05 那次生产停机就是这么来的)。
 * `test/clientBundleSafety.test.ts` 从每个 `'use client'` 出发走引用闭包,会挡住。
 */

/** 加密级随机源。**不要用 `Math.random`** —— 可预测的编号 = 可枚举的玩家名单。 */
function cryptoRandom(): number {
  // 取 6 字节(48 位)再归一化:够覆盖 90 亿的取值区间且远离浮点精度边界。
  return crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48;
}

/** 生成一个候选编号。唯一性由数据库约束当裁判(见 `playerNo.ts` 的重试)。 */
export function newPlayerNo(): string {
  return playerNoFrom(cryptoRandom);
}
