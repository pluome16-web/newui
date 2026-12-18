// 「一次性运维动作」的判定口径(纯函数、无 IO)—— 给 release-notes.mjs 用。
//
// ── 为什么要有第五条 ────────────────────────────────────────────────────────
// 发布说明原来只算四件事(动数据库 / 装依赖 / 改环境变量 / 重启常驻进程),
// 而这四条的答案**全都是「你不用做任何事」** —— Fly 那条链把它们都自动化了。
// 于是整份文书里没有一处会让运维真的动手,而 `scripts/` 下每隔一阵就会新增一个
// **「必须有人跑一次」**的脚本(存量物化、唯一索引回填、退役清理……),
// 它们一个字都不会出现在运维照着做的那份文书上。
//
// 当前的受害者不止一个:`materialize-venues`(返水/打码改按场馆定价,**必须排在
// 新读侧部署之前**,顺序反了 = 配过返水的租户一分不发、打码比例全跳回 100%,
// 而后台每一页都正常)、`playerno:backfill`、`paypwd:require-backfill`、
// `geoip:import`、`seed` …… 这些话现在只活在 `docs/handover-deployment.md` §3,
// **而那不是运维照着做的那份文书。**
//
// ── 判据为什么是三个条件,而不是「新增了 scripts 文件」──────────────────────
// 本文件所在的这条链已经栽过两次**误报**,两次的代价都是同一个:**这一栏从此没人看**
// (「文件名含 migration」把一个对拍脚本算成迁移 · 让运维去 db push 日志里找
// 一个根本不会打印的 SQL 关键字)。而 `scripts/` 下绝大多数新增文件是 E2E 与探针,
// 光看「新增了 scripts 文件」的话,几乎每次发布都会吐一段假的运维动作。
//
// 所以三个条件同时成立才算:
//   ① 本次差异**新增**了 `scripts/` 下的 `.ts` / `.mjs`;
//   ② 交接文档「§3 漏了会静默失效的动作」那一节**点了它的名**
//      —— 文件名,或 package.json 里指向它的那个 npm 脚本名;
//   ③ 它登记在 `scripts/dbScriptScopes.ts` 的 **`PROD_OK_DB_SCRIPTS`**
//      (「设计上就要连生产库」那一档)。
// ② 里的 npm 别名不是可选项:`playerno:backfill` / `paypwd:require-backfill`
// 在 §3 里只以命令名出现,按文件名匹配会**两条都漏**(实测)。
//
// **只扫 §3,不扫全文**:§4「命令分类」列着**全部** npm 脚本,按全文判的话
// 每加一个脚本都会命中,判据当场退化成条件 ① 一条。
//
// ── 条件 ③ 是 2026-09-13 补的:§3 里住着「开发机要做一次」的东西 ─────────────
// §3 的标题是「漏了会静默失效」,**不是**「必须有人在生产上跑」—— 两者不是一回事。
// `docs/releases/2026-09-10-afa62dc.md` 列了 7 个脚本,其中 `commit-msg-checks.mjs` /
// `changelog-completeness.mjs` / `staged-imports-resolve.mjs` 是**开发机的提交钩子**
// (§3「提交前置检查」那一节),不碰生产库一个字节。清单里掺了假项,运维会学会
// 跳着看,真要跑的那几条就更容易漏(远端就漏跑过 `migrate-categories-2026-08-28.ts`)。
//
// **为什么是登记表,而不是一张「钩子脚本排除名单」**:名单每加一个钩子就要有人记得
// 回来补一行,漏掉时的表现恰好是「这一栏又开始误报」—— 本仓库栽过名单式判据
// (`preLaunchFixes2` 那张硬编码前缀表,见 change-discipline「环境 = 我这台机器」)。
// 登记表是**被机器逼着维护的**:`test/testDbGate.test.ts` 从 import 闭包算出谁经 Prisma
// 连库,新脚本不登记就红、登记了不连库也红。所以「它在不在 PROD_OK」是一个有人管着的事实,
// 不是又一份手抄。
//
// **条件 ③ 认不出什么(接受的口子,明写)**:不经 Prisma、而是经子进程 CLI 动生产的脚本
// (`db-backup.mjs` 跑 `pg_dump`、`deploy.mjs` 跑 `prisma db push`)不在登记表的判据面内,
// 就算新增且被 §3 点名也**不会**吐。今天 §3 点名的脚本里只有这两个与常驻进程
// (`worker.mjs` / `payout-signer.mjs`,重启另有一栏)落在这一档,都不是「新增一个一次性脚本」
// 的形状。将来真出现这种一次性脚本,要么让它走 Prisma,要么回来给登记表加一档 —— 别加名单。
//
// ── 这个判据认不出什么(说清楚,别让人以为它是全覆盖)────────────────────────
// **脚本先进仓库、过一阵才被写进 §3** 的那种,本次差异里条件 ② 不成立,不会吐。
// 六个历史样本里 `profile-backfill.ts` 正是这一形态(脚本 83bf4d0,文档 bce664a),
// 另外五个都是同一个提交里一起进来的,所以按「上次发布 → HEAD」这种真实范围取差异
// 时多半仍会命中。想连这一档也接住,只能去判「§3 新增了小节标题」——
// 而本仓库改 §3 标题(勘误、补日期)非常频繁,那条判据的误报率会高到把这一栏毁掉。
// **宁可窄,不可宽。**

/** §3 的标题形状:`## 3. 漏了会**静默失效**的动作`(中间可能有 markdown 强调符)。 */
const SECTION_HEADING = /^##\s*3\..*静默失效.*$/m;

/**
 * 从交接文档全文里切出「§3 漏了会静默失效」那一节。
 *
 * **切不到时返回 null,不返回空串**(纪律 ②ᵃ):空串里当然找不到任何脚本名,
 * 判据会静默变成「本次没有一次性动作」—— 而那正是这一栏存在要解决的问题本身。
 * 调用方拿到 null 必须**说出来**,不许当成「没有」。
 *
 * @param {string} src `docs/handover-deployment.md` 全文
 * @returns {string | null}
 */
export function silentFailureSection(src) {
  const at = (src ?? '').search(SECTION_HEADING);
  if (at < 0) return null;
  const rest = src.slice(at);
  // 下一个同级标题(`## `)结束。`### ` 不会命中:`##` 后面要求是空白,而它是 `#`。
  const next = rest.slice(1).search(/^##\s/m);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** 登记表里「设计上就要连生产库」那一档的声明行。 */
const PROD_OK_DECL = /^export const PROD_OK_DB_SCRIPTS\b/m;

/**
 * 从 `scripts/dbScriptScopes.ts` 的**源文**里取出 `PROD_OK_DB_SCRIPTS` 的文件名集合。
 *
 * 读源文而不是 import:生成器是 `node` 直接跑的 `.mjs`,而且要读的是 **`--to` 那个版本**
 * 的登记表(与交接文档同一条口径 —— 拿今天的登记表判一段历史差异是错的)。
 * 解析口径与真 import 一致由 `test/deployPipeline.test.ts` 钉着(两种原理各算一遍比对)。
 *
 * **取不到时返回 null,不返回空集**(纪律 ②ᵃ):空集会让条件 ③ 恒假,
 * 这一栏静默变成「本次没有一次性动作」。调用方拿到 null 必须说「判不了」。
 *
 * @param {string} src 登记表全文(该版本没有这个文件时是空串)
 * @returns {Set<string> | null}
 */
export function prodOkScriptsFrom(src) {
  const at = (src ?? '').search(PROD_OK_DECL);
  if (at < 0) return null;
  const rest = src.slice(at);
  // 到下一个 `export` 为止 —— 后面的夹具收尾档位也是 `{ file: … }` 形状,不许越界吃进来。
  const next = rest.slice(1).search(/^export\s/m);
  const body = next < 0 ? rest : rest.slice(0, next + 1);
  const names = [...body.matchAll(/^\s*\{\s*file:\s*'([^']+)'/gm)].map((m) => m[1]);
  return names.length ? new Set(names) : null;
}

/**
 * 找出本次差异里「新增了、被 §3 点名、且登记为生产脚本」的脚本。
 *
 * @param {string[]} addedFiles `git diff --diff-filter=A` 的仓库相对路径
 * @param {string | null} section silentFailureSection 的结果
 * @param {Record<string,string>} npmScripts package.json 的 scripts 对象
 * @param {Set<string> | null} prodOkScripts prodOkScriptsFrom 的结果
 * @returns {{ status: 'ok' | 'section-missing' | 'registry-missing', actions: Array<{ file: string, mentionedAs: string, heading: string }> }}
 */
export function findOneTimeOpsActions(addedFiles, section, npmScripts, prodOkScripts) {
  if (section == null) return { status: 'section-missing', actions: [] };
  if (prodOkScripts == null) return { status: 'registry-missing', actions: [] };
  const actions = [];
  for (const file of addedFiles ?? []) {
    if (!/^scripts\/[^/]+\.(ts|mjs)$/.test(file)) continue;
    const base = file.slice(file.lastIndexOf('/') + 1);
    // 条件 ③:只认会动生产数据的脚本。提交钩子、E2E 这类就算 §3 点了名也不是运维动作。
    if (!prodOkScripts.has(base)) continue;
    // 文件名优先;命令名是第二把钥匙(§3 里 playerno:backfill 只以命令名出现)。
    const aliases = Object.entries(npmScripts ?? {})
      .filter(([, cmd]) => typeof cmd === 'string' && cmd.includes(file))
      .map(([name]) => name);
    const names = [base, ...aliases];
    const mentionedAs = names.find((n) => section.includes(n));
    if (!mentionedAs) continue;
    actions.push({ file, mentionedAs, heading: headingFor(section, names, mentionedAs) });
  }
  return { status: 'ok', actions };
}

/**
 * 选「运维该去哪一节照着做」的那个小标题 —— 运维拿它去交接文档里搜。
 * **这句「去某处找到 X」必须成立**:X 是从这份文档自己身上取下来的原文,
 * 所以照着搜必然搜得到(2026-08-27 的教训:上一次给这个生成器加提醒时,
 * 钉住的是一句没验证过的话,让运维去日志里找一个根本不会出现的东西)。
 *
 * **不取「第一次出现」**(2026-09-13 实撞):§3 里一个脚本常被别的小节**顺带提一句**,
 * 而那一句往往排在真正的执行说明前面。`materialize-venues.ts` 第一次出现在
 * 「切换到一款一行场馆之后,运营必须去配一次费率」里,执行说明却在后面的
 * 「切换**之前**必须先物化一次」—— 按首次出现取标题,发布说明把运维指到了配费率那一节,
 * 而那一步有先后顺序(物化必须排在部署之前)。
 *
 * 所以按结构判「这一处是不是在给命令」,两档:
 *   ① 任一名字以**命令形态**出现的第一处 —— 在围栏代码块里,或紧跟在
 *      `npx tsx scripts/` · `node scripts/` · `npm run ` 后面;
 *   ② 一处命令形态都没有,才退回 `fallback` 的第一次出现(原来的口径)。
 * 往上找标题时**跳过代码块里的行**:bash 注释 `## …` 长得和小标题一模一样。
 * @param {string} section
 * @param {string[]} names 文件名 + 指向它的 npm 命令名
 * @param {string} fallback 实际被点名的那个名字
 * @returns {string}
 */
function headingFor(section, names, fallback) {
  const lines = section.split('\n');
  const inFence = [];
  let fence = false;
  for (const line of lines) {
    const isFenceLine = /^\s*```/.test(line);
    inFence.push(fence || isFenceLine);
    if (isFenceLine) fence = !fence;
  }

  const isCommandForm = (line, idx, name) => {
    if (inFence[idx]) return true;
    for (let at = line.indexOf(name); at >= 0; at = line.indexOf(name, at + 1)) {
      if (/(?:npx\s+tsx\s+scripts\/|node\s+scripts\/|npm\s+run\s+)$/.test(line.slice(0, at))) return true;
    }
    return false;
  };

  let hit = lines.findIndex((line, i) => names.some((n) => line.includes(n) && isCommandForm(line, i, n)));
  if (hit < 0) hit = lines.findIndex((line) => line.includes(fallback));

  for (let i = hit; i >= 0; i--) {
    if (!inFence[i] && /^#{2,4}\s/.test(lines[i])) return cleanHeading(lines[i]);
  }
  return cleanHeading(lines[0]);
}

/** 去掉 `#` 前缀;`|` 转义 —— 这行字要塞进 markdown 表格的一格里。 */
function cleanHeading(line) {
  return line.replace(/^#+\s*/, '').trim().replace(/\|/g, '\\|');
}
