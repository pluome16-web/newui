// 「改环境变量」的判定口径(纯函数、无 IO)—— 给 release-notes.mjs 用。
//
// 2026-08-26 实撞:一次发布(01e2582..6900d88)给 `.env.example` 新增了 46 行
// (DB_POOL_SIZE / BACKUP_S3_* / OPS_ALERT_* 等,全是注释掉的可选项),而旧判定
// 只认「顶格 `KEY=`」的新增行,说明里写成「无新增变量」—— 与 fly.toml 那次
// (APP_URL)同一方向的错:**说的比实际少**。运维照着旧文档配环境,不知道有
// 这些可配项存在。
//
// 抽成纯模块的原因(纪律 ②ˣ):判定语义 grep 源码看不出来 —— 正则还在、
// 它认的东西变了,守卫照绿。守卫在 test/deployPipeline.test.ts,喂真实 diff 形状。
//
// 两档口径:
//   · 必填 = 顶格 `KEY=` —— 漏配的形态是静默失效,推之前必须设好;
//   · 可选 = 注释掉的 `# KEY=` —— 代码里有默认值,不配也能跑,但要**如实说明**,
//     不能写「无新增」。
// 「新增」= 与 from 版本(基线)比对后**首次出现的键**,不是「diff 里有 + 号」:
//   · 键已顶格存在,又出现顶格行 = 改示例值,不算新增;
//   · 键已注释存在,新增**顶格**行 = 从可选提成必填,按必填报(正是要人动手的那种);
//   · 键已注释存在,又新增注释行 = 换写法/挪位置(BACKUP_S3_ENDPOINT 的三家模板
//     就是这形态),不算新增。

/**
 * 解析一行:是 `KEY=` 或 `# KEY=` 形式则返回键名与是否被注释,否则 null。
 * 键名要求全大写且紧跟 `=`(与 `.env.example` 的实际写法一致)—— 注释里的中文
 * 说明句不会命中。
 * @param {string} line
 * @returns {{ key: string, commented: boolean } | null}
 */
export function envKeyOf(line) {
  const m = /^(#+\s*)?([A-Z][A-Z0-9_]*)=/.exec(line);
  return m ? { key: m[2], commented: m[1] !== undefined } : null;
}

/**
 * 把 `.env.example` 的 diff 新增行分成「新增必填」与「新增可选」两组(键名去重,按出现顺序)。
 * @param {string} baselineContent from 版本的 .env.example 全文;文件当时不存在传 ''(全部键都算新增,宁可多提醒)
 * @param {string[]} addedLines diff 的新增行,已去掉行首的 '+'
 * @returns {{ required: string[], optional: string[] }}
 */
export function classifyEnvAdditions(baselineContent, addedLines) {
  const baseRequired = new Set();
  const baseOptional = new Set();
  for (const line of baselineContent.split('\n')) {
    const e = envKeyOf(line);
    if (e) (e.commented ? baseOptional : baseRequired).add(e.key);
  }
  const required = [];
  const optional = [];
  for (const line of addedLines) {
    const e = envKeyOf(line);
    if (!e) continue;
    if (!e.commented) {
      if (!baseRequired.has(e.key) && !required.includes(e.key)) required.push(e.key);
    } else if (!baseRequired.has(e.key) && !baseOptional.has(e.key) && !optional.includes(e.key)) {
      optional.push(e.key);
    }
  }
  // 同一批 diff 里一个键既有注释行又有顶格行(边写模板边启用),按必填算,不重复列。
  return { required, optional: optional.filter((k) => !required.includes(k)) };
}
