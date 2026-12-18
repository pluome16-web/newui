// 回归聚合器(`scripts/test-rewards.mjs`)从 `.env` **只补加密密钥**给子进程(2026-09-13,战役「聚合器加密密钥透传」T01)。
//
// ── 为什么要有这一步 ─────────────────────────────────────────────────────────────
// 聚合器自己从不加载 `.env`(它只从里面抠出 DATABASE_URL 那一行推导测试库址),起子进程时透传的是
// **它自己的** `process.env`。于是 shell 里没 export `CUSTODY_ENC_KEY` 的机器上,凡是走到加密入库
//(`src/lib/secretBox.ts`)的 E2E 都红在「CUSTODY_ENC_KEY 未配置」—— 红在被测逻辑之前,一条断言都没走到。
// 聚合器原先的注释假设「脚本 import `src/lib/prisma` 时 Prisma Client 会顺手把 .env 整份装进 process.env」,
// 不成立(指挥官实测:进程起始 / import @prisma/client 之后 / import src/lib/prisma 之后,三个时点都没有;
// 本单用聚合器本身复现:shell 里没有这个变量时,第 4 步「SGPay 法币充值 E2E」红在「CUSTODY_ENC_KEY 未配置」)。
//
// ── 为什么只补白名单、不整份加载 ─────────────────────────────────────────────────
// `.env` 里的 DATABASE_URL 指向本机 `betting` 库。整份加载会让**聚合器进程自己**的
// `process.env.DATABASE_URL` 变成那个地址 —— 今天两处 spawn 都在展开之后用测试库址盖住了,
// 但将来新加的一处 spawn、或任何一处直接读它的代码,就会静默打到 `betting`。
// 所以这里只认 `FILL_KEYS`;守卫 `test/e2eEnvFill.test.ts` 喂一份含 DATABASE_URL 的 .env 钉住这一点。
//
// ── 口径与 `next start` 读 .env 一致:**只在「未定义」时补** ──────────────────────
// HTTP 层的测试实例由 `next start` 自己读 .env,而 `@next/env` 只填 `process.env` 里 `undefined` 的键
//(shell 里设成空串的不会被 .env 盖掉)。聚合器若按「空串也补」,脚本与实例就会拿到不同的钥匙 ——
// 那是这类缺陷最贵的形态(脚本写进去的密文实例解不开)。所以判据是 `=== undefined`,两边同口径。
//
// ── 两把钥匙不一致:**拒绝运行,不设逃生口**(PO 2026-09-13 定,台账 D-214)───────────
// shell 里有一把、`.env` 里有另一把(或 shell 里设成了空串)时,本轮自己写的密文两边解得开,
// 但**测试库里上一轮用 `.env` 那把写下的密文会全部解不开**(fail-closed),红出现在与加密毫不相干的地方 ——
// 与 `scripts/deploy.mjs`「密钥来源核对」拦的是同一件事(2026-09-02 部署终端 export 了另一把)。
// 本机测试库没有正当理由用另一把钥匙,所以判成拒绝(`reject`),聚合器在**任何 spawn 之前**退出。
// 真要换钥匙:把新值写进 `.env` —— 那才是唯一的事实来源。
//
// ── 聚合器不发明钥匙 ─────────────────────────────────────────────────────────────
// 只搬 `.env` 里已有的值;`.env` 没有就什么都不做。**绝不**给默认值 ——
// 聚合器第一版写过 `|| '<E2E 专用值>'`,盖掉了真钥匙,库里用真钥匙加密的行全部解不开(见 test-rewards.mjs)。
//
// 本模块**不打印任何值,也不打印指纹**:输出只有键名与「补了 / 已有 / 不一致」,
// 聚合器的输出会被贴进聊天与报告。

import { readFileSync } from 'node:fs';

/**
 * 允许从 `.env` 补进聚合器进程的键。**只放加密层读的那两把**(`secretBox.ts` 的 `encKey` / `legacyKey`):
 *  · `CUSTODY_ENC_KEY` —— 加密,以及解当代密文;
 *  · `CUSTODY_ENC_KEY_OLD` —— 轮换期间解 `v1:` 旧密文。实例从 .env 读得到它时脚本也必须读得到,否则两边解密能力不同。
 * 守卫按 `secretBox.ts` 实际读的键**双向**比对这张表。加任何别的键之前先回答:
 * 它会不会改变「聚合器自己连哪个库」?会的话不许进来。
 */
export const FILL_KEYS = Object.freeze(['CUSTODY_ENC_KEY', 'CUSTODY_ENC_KEY_OLD']);

/** `.env` 文本里某个键的值(与 `deploy.mjs` 密钥来源核对同一种解析:整行 `KEY=`、去首尾空白与一层引号)。没有这一行返回 undefined。 */
export function envFileValue(envText, key) {
  const line = envText.split('\n').find((l) => l.startsWith(`${key}=`));
  if (line === undefined) return undefined;
  return line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '');
}

/**
 * 纯判定:给定 `.env` 文本与当前环境,算出要补哪些键、要不要拒绝运行。**不改任何东西**。
 * @param {string} envText
 * @param {Record<string, string | undefined>} env
 * @returns {{ fill: Record<string, string>, kept: string[], mismatched: string[], emptyInShell: string[], missing: string[], reject: string[] }}
 *   fill:要补进去的键值 · kept:环境里已有且与 .env 一致 · mismatched:环境里已有且与 .env **不一致**
 *   · emptyInShell:环境里设成了空串(.env 里有值)· missing:.env 与环境里都没有
 *   · reject:**要拒绝运行的键** = mismatched ∪ emptyInShell(非空即拒绝)
 */
export function planEnvFill(envText, env) {
  const fill = {};
  const kept = [];
  const mismatched = [];
  const emptyInShell = [];
  const missing = [];
  for (const key of FILL_KEYS) {
    const fileVal = envFileValue(envText, key);
    const cur = env[key];
    if (fileVal === undefined || fileVal === '') { // .env 里没有这把:聚合器不发明
      if (cur === undefined) missing.push(key);
      continue;
    }
    if (cur === undefined) fill[key] = fileVal;
    else if (cur === '') emptyInShell.push(key);
    else if (cur === fileVal) kept.push(key);
    else mismatched.push(key);
  }
  return { fill, kept, mismatched, emptyInShell, missing, reject: [...mismatched, ...emptyInShell] };
}

/**
 * 读 `.env` 并把 `planEnvFill` 的结论写进 `env`(默认 `process.env`)。
 * **没有 `.env` 时安静跳过**(CI 就是这种情形:密钥由 workflow 喂进环境变量;没有 .env 也就没有「不一致」可言,不拒绝);
 * 其余读取错误照常抛。**要不要退出由调用方看 `reject` 决定** —— 这里只判不退。
 * @param {string | URL} path
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ envFile: boolean, fill: string[], kept: string[], mismatched: string[], emptyInShell: string[], missing: string[], reject: string[] }} 只含键名,不含值
 */
export function fillEnvFromFile(path, env = process.env) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { envFile: false, fill: [], kept: [], mismatched: [], emptyInShell: [], missing: [], reject: [] };
    throw e;
  }
  const plan = planEnvFill(text, env);
  if (plan.reject.length === 0) Object.assign(env, plan.fill);
  return {
    envFile: true, fill: Object.keys(plan.fill), kept: plan.kept, mismatched: plan.mismatched,
    emptyInShell: plan.emptyInShell, missing: plan.missing, reject: plan.reject,
  };
}

/** 拒绝运行时给人看的整段说明。**只出现键名**,绝不出现值或指纹。`reject` 为空返回 null。 */
export function rejectMessage(r) {
  if (!r.reject.length) return null;
  const lines = ['❌ 加密密钥:当前 shell 里的钥匙与 .env 对不上 —— 拒绝运行(还没有起任何步骤)。'];
  for (const k of r.mismatched) lines.push(`   · ${k}:shell 里有一把,.env 里是另一把`);
  for (const k of r.emptyInShell) lines.push(`   · ${k}:shell 里设成了空串,而 .env 里有值(测试实例与脚本都不会用 .env 那把)`);
  lines.push(
    '   按 shell 那把跑的话,测试库里上一轮用 .env 那把写下的密文会全部解不开(fail-closed),',
    '   红会出现在与加密毫不相干的地方。',
    `   改法:unset ${r.reject.join(' ')} 再跑(或换个干净终端);真要换钥匙,把新值写进 .env。`,
  );
  return lines.join('\n');
}

/** 放行时给人看的几行。**只出现键名**,绝不出现值或指纹。 */
export function describeEnvFill(r) {
  if (!r.envFile) return ['加密密钥:没有 .env,不补(CI 形态:由环境变量提供)'];
  const lines = [];
  if (r.fill.length) lines.push(`加密密钥:已从 .env 补齐 ${r.fill.join(' / ')}(环境里原本没有)`);
  if (r.kept.length) lines.push(`加密密钥:环境里已有 ${r.kept.join(' / ')},与 .env 一致`);
  if (r.missing.includes('CUSTODY_ENC_KEY')) {
    lines.push('⚠️  .env 与 shell 里都没有 CUSTODY_ENC_KEY —— 聚合器不发明钥匙;走到加密的 E2E 会红在「CUSTODY_ENC_KEY 未配置」。');
  }
  return lines;
}
