import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { repoFiles } from './scanFiles';

// `scripts/` 下「谁会自己连数据库」的**判据实现** —— 抽成纯模块是为了能被真跑
//(纪律 ②ˣ:判定口径不许只靠 grep 源码;grep 能证明某个符号出现过,
// 永远证明不了它此刻指的是什么)。
//
// ── 判据:从脚本出发走 import 闭包,看它会不会拿到 Prisma Client ────────────
// 到达 `src/lib/prisma.ts` / `src/lib/simulationPrisma.ts`,或者自己
// `new PrismaClient(` —— 也就是「这个进程自己经 Prisma 读写数据库」。
// 按**文件名**判(`e2e-` 前缀之类)是不行的:`e2e-backfill.ts` 是 e2e,
// `category-key-backfill.ts` 是运维脚本,两者名字里都有 backfill。
//
// ── 写这个判据时当场抓到的两个漏 ──────────────────────────────────────────
// ① **动态 `import()` 必须算**。`e2e-payout-probe.ts` / `e2e-payout-disputed.ts`
//    要先起本地 JSON-RPC 桩再 `await import()` 业务模块(链登记表在模块加载时读 env),
//    顶层只 import node 内置 —— 只扫静态 import 的话,**这两个最该被抓的漏在外面**。
// ② **模板字符串里的夹具代码不是 import**。`scan-concurrency.mjs` 把一段"资损原形"
//    的示例代码写在反引号里,里头有 `import { Prisma } from '@prisma/client'` ——
//    判据的**第一版**按「闭包里出现 `@prisma/client`」判,那个纯源码扫描器当场被误判成
//    连库脚本(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
//    ⚠️ **现在这一步在仓库上零命中,别据此删掉它**:判据换成「到达 `prisma.ts` / 自己 new」
//    之后那一处不再误判(证伪实测:去掉这一步,登记表那条断言仍然绿)。它守的是另一半 ——
//    `new PrismaClient(` 的检测也走 `stripNonCode`,一段写在反引号里的示例代码
//    会让任何纯扫描器被判成连库脚本。自检断言钉着它,零命中不等于不需要。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** 注释与模板字符串都不是代码 —— 两者里都出现过长得像 import 的东西。 */
export function stripNonCode(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/`[^`]*`/g, '``');
}

/** 一个文件里所有**运行时**模块说明符(`import type` 擦除,不算;动态 `import()` 算)。 */
export function specsOf(src: string): string[] {
  const out: string[] = [];
  const s = stripNonCode(src);
  // `[^;]*?` 而不是 `[\s\S]*?`:裸 `import './x';`(无 from)会让跨行的非贪婪匹配
  // 一路吞到**下一条** import 的 from 上,于是那一条的 `import type` 前缀被吃掉、
  // 类型导入被当成运行时依赖。写这条自检时当场撞到的。
  for (const m of s.matchAll(/(?:^|\n)\s*(?:import|export)\s+([^;]*?)from\s*['"]([^'"]+)['"]/g)) {
    if (/^type\s/.test(m[1].trim())) continue; // `import type { X } from` —— 编译期擦除
    out.push(m[2]);
  }
  for (const m of s.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of s.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}

/** 只跟项目内部的模块;第三方包不展开。 */
function resolveLocal(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(dirname(join(ROOT, fromFile)), spec);
  else return null;
  for (const ext of ['.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx', '']) {
    const p = `${base}${ext}`;
    if (existsSync(p) && statSync(p).isFile()) return p.slice(ROOT.length + 1);
  }
  return null;
}

const DB_MODULES = new Set(['src/lib/prisma.ts', 'src/lib/simulationPrisma.ts']);

/** 所有 `scripts/` 下的可执行/可引用源码文件(相对仓库根)。 */
export function scriptFiles(): string[] {
  return repoFiles(/^scripts\/.+\.(ts|mjs|js)$/);
}

/**
 * 连库脚本 → 它是怎么连上的(一条完整引用链,报错要说得出「谁 → 谁 → 炸在哪」)。
 * 键是**去掉 `scripts/` 前缀**的文件名,与 `scripts/dbScriptScopes.ts` 的登记表对齐。
 */
export function dbScripts(): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const entry of scriptFiles()) {
    const name = entry.slice('scripts/'.length);
    if (/\bnew PrismaClient\s*\(/.test(stripNonCode(read(entry)))) {
      hits.set(name, [entry, '(自己 new PrismaClient)']);
      continue;
    }
    const seen = new Map<string, string[]>([[entry, [entry]]]);
    const queue = [entry];
    let chain: string[] | null = null;
    while (queue.length && !chain) {
      const cur = queue.shift()!;
      const path = seen.get(cur)!;
      for (const spec of specsOf(read(cur))) {
        const next = resolveLocal(cur, spec);
        if (!next) continue;
        if (DB_MODULES.has(next)) { chain = [...path, next]; break; }
        if (seen.has(next)) continue;
        seen.set(next, [...path, next]);
        queue.push(next);
      }
    }
    if (chain) hits.set(name, chain);
  }
  return hits;
}
