// 把「这次构建的是哪个提交」写进构建信息文件,供 `/api/health` 在运行时回报。
// 由 `prebuild` 调用(每次 `npm run build` 都会重新生成),也可单独 `npx tsx scripts/gen-build-info.ts`。
//
// ── 为什么需要它 ────────────────────────────────────────────────────────────
// 部署完要能回答:**跑起来的到底是不是我刚发的那个版本?** 本项目栽过(纪律 ①′):
// 实例因端口被占没起来,而 curl 返回 200 —— 那是另一个会话的旧构建,验收全部作废。
// **拿状态码当身份证是不行的。**
//
// ── 为什么写文件、为什么文件名从 lib 取 ─────────────────────────────────────
// `next start` 与构建是两个进程,构建时的 shell 变量传不过去;而服务端代码里读环境变量
// 是运行时求值、不会被内联进产物。写文件最直白且不挑部署方式。
// 文件名与解析口径都在 `src/lib/buildInfo.ts`,**写入端与读取端共用同一个常量** ——
// 第一版是各写一遍 + 源码守卫,证伪时没红(守卫扫到的是注释里的同名字符串)。
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_INFO_FILE, type BuildInfo } from '../src/lib/buildInfo';
import { splitDirty } from './buildScope.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// `trim` 默认开(版本号那类输出要去掉换行),但 **porcelain 必须原样取**:
// 状态字段的前导空格是有意义的,` M path` 被 trim 成 `M path` 之后每条路径都会
// 错位一个字符(2026-09-05 干跑实撞,详见 buildScope.mjs 里那段注释)。
function tryGit(cmd: string, trim = true): string {
  try {
    const out = execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return trim ? out.trim() : out;
  } catch {
    // 不是 git 工作区(例如用打包产物部署)时不炸 —— 构建不该因为拿不到版本号而失败。
    return '';
  }
}

// **Docker/CI 路径拿不到 git**(`.dockerignore` 排除了 `.git`),所以先看构建参数。
// 复用既有的 `APP_VERSION` 而不是另起一个名字:自托管实例向中心上报版本读的就是它
// (`api/internal/report`),而在此之前**没有任何构建路径设过它** —— 一直上报 null。
// 一个概念一个名字,顺带把那个空值补上(数同类)。
const injected = (process.env.APP_VERSION ?? '').trim();
const sha = injected || tryGit('rev-parse --short HEAD');
// 工作区有**进构建的**未提交改动时标出来:演示环境上出现 `-dirty` 就说明有人在
// 服务器上直接改过会影响这份产物的文件。
//
// 判据来自 `scripts/buildScope.mjs` —— 与 `deploy.mjs` 的工作树干净闸**是同一份代码**,
// 不是「同一条规则」。各写一遍的形态是:闸放行了(只有 docs/ 脏),而这里照样打上
// `-dirty`,于是同一次部署给出两个互相打架的结论,部署的人只能「再跑一次看看」。
// `test/deployCleanTree.test.ts` 钉住两处都从这个模块取判据。
const dirty = !injected && sha && splitDirty(tryGit('status --porcelain -z', false)).build.length > 0 ? '-dirty' : '';
const info: BuildInfo = { commit: sha ? sha + dirty : 'unknown', builtAt: new Date().toISOString() };

writeFileSync(join(ROOT, BUILD_INFO_FILE), `${JSON.stringify(info, null, 2)}\n`, 'utf8');
console.log(`build-info: ${info.commit}`);
