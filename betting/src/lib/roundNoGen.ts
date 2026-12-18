import crypto from 'node:crypto';
import { roundNoFrom } from './roundNoSpec';

/**
 * 注单号的**生成**(不查库)。口径在 `roundNoSpec.ts`,分配与撞号重试在 `roundNo.ts`(T03)。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────────
 * 照 `playerNoGen.ts` 的先例:调用方对「能 import 什么」的要求互相冲突 ——
 *   · 三条下注链路 / 后台 → 走分配层(它带 `server-only` + prisma,做发号与撞号重试)
 *   · **`prisma/seed.ts` 与存量回填脚本** → 用自己的 `PrismaClient`,不该被拖进
 *     `src/lib/prisma` 那条引用链(会开出第二个连接池,而它只是想要一个号)
 *
 * 于是把「纯生成」这一段拆出来:**无 `server-only`、无 prisma**,只依赖随机源与口径层。
 * 拆的价值不在省一次 import,在于**生成规则仍然只有一处** ——
 * 回填脚本自己写一份随机数的话,库里会混着两种形态的号,而没人看得出来。
 *
 * ⚠️ 本文件含 `node:crypto`,**客户端组件不许引它**(浏览器打不进 `node:` 内置模块,
 * 真构建会直接失败 —— 2026-08-05 那次生产停机就是这么来的)。
 * `test/clientBundleSafety.test.ts` 从每个 `'use client'` 出发走引用闭包,会挡住。
 */

/** 加密级随机源。**不要用 `Math.random`** —— 可预测的号 = 可枚举别人的注单。 */
function cryptoRandom(): number {
  // 取 6 字节(48 位)再归一化:够覆盖 10¹⁰(约 33.2 位)的随机段,且远离浮点精度边界。
  return crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48;
}

/**
 * 生成一个候选注单号。唯一性由数据库约束当裁判(重试在 T03 的分配层)。
 *
 * @param siteDay 站点时区下的 `YYYY-MM-DD`(`siteTime.siteDate()` 的输出)。
 *                形态不对会抛错 —— 理由见 `roundNoSpec.roundNoFrom`。
 */
export function newRoundNo(siteDay: string): string {
  return roundNoFrom(siteDay, cryptoRandom);
}
