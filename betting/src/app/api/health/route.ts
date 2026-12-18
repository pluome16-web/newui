import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '@/lib/prisma';
import { BUILD_INFO_FILE, parseBuildInfo, type BuildInfo } from '@/lib/buildInfo';
import { NextResponse } from 'next/server';

/**
 * 存活/就绪探针 + **版本身份证**。
 *
 * 发布完之后运维要能回答「跑起来的是不是我刚发的那个版本」。本项目栽过(纪律 ①′):
 * 实例因端口被占**没起来**,而 curl 返回 200 —— 那是另一个旧进程,验收全部作废。
 * **状态码不是身份证。**
 *
 * 文件名与解析口径都在 `lib/buildInfo`(写入端 `scripts/gen-build-info.ts` 共用同一份),
 * 这里只负责**读文件**这一件事 —— 口径留在纯层才测得到。
 *
 * ── 为什么公开这个信息 ──────────────────────────────────────────────────────
 * 短提交号对外部没有可利用价值(仓库是自建私有的,拿到它也映射不到代码),
 * 换来的是「发布有没有生效」可以被一条 curl 机械确认。若将来仓库公开,这条要回来重新评估。
 */
export const dynamic = 'force-dynamic';

let cached: BuildInfo | null = null;
function buildInfo(): BuildInfo {
  // 每个进程只读一次:文件在构建时写死,运行期不会变。
  if (cached) return cached;
  let raw: string | null = null;
  try {
    raw = readFileSync(join(process.cwd(), BUILD_INFO_FILE), 'utf8');
  } catch {
    raw = null; // 文件不在(未经 prebuild 的启动方式)→ 交给纯层回落,不抛
  }
  cached = parseBuildInfo(raw);
  return cached;
}

export async function GET() {
  const { commit, builtAt } = buildInfo();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ ok: true, status: 'healthy', commit, builtAt, time: new Date().toISOString() });
  } catch {
    // 数据库连不上也要报版本 —— 排查时第一个问题往往就是「这台跑的是哪个版本」。
    return NextResponse.json({ ok: false, status: 'db_unreachable', commit, builtAt }, { status: 503 });
  }
}
