#!/usr/bin/env node
// 生产部署:停 → 建 → 起。用法:npm run deploy
//
// ── 为什么要有这个脚本 ──────────────────────────────────────────────────────
// 2026-07-25 生产上 6 个后台页面同时报 `Application error: a client-side exception`。
// 根因不是代码:我在 :3000 实例**仍在运行时**执行了 `rm -rf .next && npm run build`。
// 运行中的 Next 实例会按需从磁盘读 chunk,而 `.next` 已经被换成另一份构建 ——
// 老实例去取的 chunk 文件名已经不存在了,于是整页白屏。
//
// 在此之前,防止这件事的全部保障是"我记得要先停再建再起"。**记忆不是守卫。**
// 这个脚本把顺序固化,并且**在有实例存活时拒绝构建** —— 那一步是硬闸,不是提示。
//
// 它只管本机的 next 实例(扫链 worker / 出款 signer 是独立进程,不在此列,也不该被它停)。

import { spawn, spawnSync, execSync } from 'node:child_process';
import { existsSync, rmSync, statSync, openSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { decideDirty } from './buildScope.mjs';
// 下面每一处同步子进程都要带 `maxBuffer: SPAWN_MAX_BUFFER` —— 不写就是 Node 默认的 1MB,
// 输出一超过子进程就被杀掉、退出码不是 0(2026-09-11 前置检查因此把全绿的单测报成「未通过」)。
// 为什么、以及「没跑完」和「没过」怎么分,写在 deploySpawn.mjs 文件头。
import { SPAWN_MAX_BUFFER, precheckFailure, buildFailure } from './deploySpawn.mjs';

const root = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.PORT ?? 3000);
// 服务输出落盘 —— 原本是 stdio:'ignore'(2026-07-29 联调期发现):三方回调进不进得来、
// 为什么被拒,全都看不到,只能靠对方口述。外部对接的排障必须有我方独立证据。
const LOG = `${root}logs/server.log`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 进程的工作目录。取不到就返回 null(下面按「当成本仓的」保守处理)。 */
function cwdOf(pid) {
  try {
    // macOS 与 Linux 都有 lsof;Linux 上也可以读 /proc,但这里一套写法够用
    const out = execSync(`lsof -a -d cwd -p ${pid} -Fn 2>/dev/null || true`, { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
    const line = out.split('\n').find((l) => l.startsWith('n'));
    return line ? line.slice(1) : null;
  } catch { return null; }
}

/** **本仓**的 next 服务进程(dev 与 start 都算 —— 两者共用 .next,都会被构建打断)。
 *
 *  必须按工作目录过滤,不能只按进程名:2026-07-27 实测本机同时跑着另一个项目的
 *  next-server(不同大版本、自己的 .next)。只按名字匹配会有两个错误后果 ——
 *  ① 停机那步**杀掉别人的服务**;② 更隐蔽的是下面那道硬闸会因为**与本仓无关的进程**
 *  一直存活而拒绝构建,于是"部署被别的项目挡住"。取不到 cwd 时按本仓算(保守:
 *  宁可多拦一次,也不要漏掉一个真在读我们 .next 的实例)。 */
function nextPids() {
  try {
    const out = execSync("pgrep -f 'next-server|next start|next dev' || true", { encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
    const repo = root.replace(/\/$/, '');
    return out.split('\n').map((s) => s.trim()).filter(Boolean).map(Number)
      .filter((p) => p !== process.pid)
      .filter((p) => { const c = cwdOf(p); return c === null || c === repo; });
  } catch { return []; }
}

function step(msg) { process.stdout.write(`▶ ${msg} … `); }
function ok(extra = '') { console.log(`✓${extra ? ' ' + extra : ''}`); }
function die(msg) { console.log('❌'); console.error(msg); process.exit(1); }

async function main() {
  const t0 = Date.now();

  // ── ⓪ 前置闸(**必须在「停」之前**)─────────────────────────────────────────
  //
  // 2026-08-05 的事故:一次构建失败让**生产站点停了十几分钟**。根因不是那个编译错误,
  // 是这个脚本的顺序 —— 停 → 建 → 起,构建炸在第二步时实例已经停了,于是什么都起不来。
  //
  // 脚本本身的设计是对的(**绝不拿半成品去起服务**)。缺的是这一步:
  // **先验,验不过就根本不停机。** 失败从「线上停机 + 要排查」变成「什么都没发生」。
  //
  // 验什么:typecheck + 单测 + **文档生成**。那次真正会红的是单测里的打包面守卫
  //(客户端组件不许拽进服务端专属模块)—— 它就是为那次事故装的。
  //
  // **文档生成是 2026-08-10 加进来的,而且必须加。** 那天把 `prebuild` 的 `|| true` 去掉了
  //(它此前吞掉四个生成脚本的退出码,`features.xlsx` 因此停更了一段时间而每次构建都显示正常)。
  // 但 `prebuild` 跑在 `npm run build` 里,也就是**停机之后的第二步** —— 让它硬失败却不前移,
  // 等于把一个文档生成的小毛病升级成生产停机,正好复刻这个前置闸当初要防的那次事故。
  // 所以两件事必须同批:**去掉吞没** + **把它挪到停机之前跑一遍**。
  // 它是幂等的(重新生成同样的产物),在这里跑一次、构建时再跑一次没有副作用。
  //
  // 逃生口 `DEPLOY_SKIP_CHECKS=1`:线上正躺着、而检查因为无关原因红了时要能强行部署。
  // 要显式写环境变量,**且成功输出里会留痕** —— 否则它会变成默认用法。
  // ── ⓪ shell 里的密钥不许盖过 .env ────────────────────────────
  //
  // 2026-09-02 实撞:部署用的那个终端里 `export CUSTODY_ENC_KEY=<另一把>`,
  // 而 **shell 变量优先于 `.env`** —— 于是新起的服务器用了野钥匙。
  // 表现是「自动打款突然 500、日志刷 AES 认证失败」,库里的密文一条没坏,
  // 但那个进程谁的都读不懂,只读得懂它自己新写进去的。排查花了近一小时。
  //
  // **这一秒本来就能拦住**:部署脚本手里同时有 `process.env` 和 `.env`,
  // 两者不一致是个纯机械判定。放在最前面 —— 比 typecheck 还早,
  // 因为它拦的不是「代码有问题」,是「这次部署会把数据变成读不出来的」。
  //
  // 只比指纹,**绝不打印密钥本身**(这个脚本的输出会进日志、会被贴进聊天)。
  // 不设逃生口:真要用另一把,就把它写进 `.env`——那才是唯一的事实来源。
  step('密钥来源核对(shell 不许盖过 .env)');
  {
    const fp = (v) => createHash('sha256').update(v).digest('hex').slice(0, 8);
    let envFile = '';
    try { envFile = readFileSync(`${root}.env`, 'utf8'); } catch { /* 没有 .env:交给后面的检查 */ }
    const KEYS = ['CUSTODY_ENC_KEY', 'AUTH_SECRET'];
    const bad = [];
    for (const k of KEYS) {
      const line = envFile.split('\n').find((l) => l.startsWith(`${k}=`));
      if (!line) continue;                       // `.env` 里没有这一项就没有「盖过」可言
      const fileVal = line.slice(k.length + 1).trim().replace(/^["']|["']$/g, '');
      const shellVal = process.env[k];
      if (shellVal === undefined) continue;      // 没 export,正常情况
      if (shellVal !== fileVal) bad.push({ k, shell: fp(shellVal), file: fp(fileVal) });
    }
    if (bad.length) {
      console.log('❌');
      for (const b of bad) console.error(`   ${b.k}:shell=${b.shell}… 而 .env=${b.file}…`);
      die('当前 shell 里的密钥与 `.env` 不一致,而 **shell 优先** ——\n'
        + '这样起来的实例会用 shell 那把:它读不懂库里已有的密文(收款 xpub / 出款密钥 /\n'
        + '邮箱密码 / 客服与 LLM 密钥),而它新写进去的别人也读不懂。**实例没有停。**\n'
        + '要么 `unset` 掉它们再部署(或换个干净终端),要么把新值写进 `.env`。');
    }
    ok();
  }

  // ── ⓪ 进构建的路径必须干净(**同样在「停」之前**)──────────────────────────
  //
  // 2026-09-05 实测:本机 :3000 上跑着的实例自报版本 `304765c-dirty` —— 它是从一棵
  // **带着未提交改动**的工作树里构建出来的,而当时这棵树上同时有三个会话在写。
  // 那些在途代码就这么被一起构建、被起了起来,跑了约 11 小时。**没有人决定过要部署它们。**
  //
  // 为什么是硬闸而不是提示:构建出来的东西**对应不上任何一个提交** —— 出事时既回不去
  //(不知道该 checkout 哪个 sha),也查不回来(那几份在途改动之后还会被继续改)。
  // 而它的形态是**静默**的:健康检查自称 healthy、页面一切正常,唯一线索是
  // `/api/health` 里那个没人会去读的 `-dirty` 后缀。
  // 这个脚本的文件头写着「记忆不是守卫」—— 它当年拦的是「我记得要先停再建」,
  // 这一条拦的是「我记得部署前要先提交」。
  //
  // ── 判据为什么不是「整棵树干净」(2026-09-05 当天改,PO 拍板)──────────────
  // 第一版按 `git status --porcelain` 非空就拦。**当天就暴露了它在这棵树上的形态**:
  // 同时有三四个会话在写 `docs/`(别的战役的 plan、诊断稿、生成的 features.xlsx),
  // 于是「整棵树干净」在工作时间里基本不会出现 → 每次都拦 → 每次都 `ALLOW_DIRTY=1`
  // → 逃生口变成默认动作,闸退化成摆设。而那几项脏文件里 `src/` 一个字节都不脏,
  // 构建出来的代码就是 HEAD —— 拦它没有换来任何安全。
  //
  // 所以判据收窄成:**脏路径进不进构建**(`scripts/buildScope.mjs`,那里写着为什么
  // 是「白名单不进构建」而不是反过来 —— 名单式判据漏一条就是静默放行)。
  // 不进构建的脏路径**打印清单 + 明说构建结果仍对应 HEAD**,然后放行。
  //
  // 判据与 `gen-build-info.ts` 打那个 `-dirty` 用的**是同一份代码**(不是「同一条规则」——
  // 各写一遍就会出现「闸放行了、而健康检查说 dirty」这种自相矛盾,而这句话原先
  // 只写在注释里。注释不是守卫,现在由 test/deployCleanTree.test.ts 钉住)。
  //
  // **拒绝时必须把脏路径列出来**:这棵树上常有四五个会话在写,只说一句「不干净」的话,
  // 人判断不出那是不是自己的东西,下一步动作就只剩「再跑一次看看」。
  //
  // 不是 git 工作区时(拿打包产物部署)**不拦**,但会在这一行显式说出来 ——
  // 静默放行是最坏形态:闸在不在、判没判,输出里必须看得出来。
  //
  // 逃生口 `DEPLOY_ALLOW_DIRTY=1`:线上躺着、而要发的那个修复就在手边还没来得及提交时,
  // 要能强发。收窄之后它的语义也跟着窄了 —— 现在是「**连进构建的脏也放**」。
  // 与 `DEPLOY_SKIP_CHECKS` 同形 —— 显式环境变量才生效,**且真的绕过时
  // 会留在成功输出里**,否则它会变成默认用法(而这次部署发了什么就再也说不清了)。
  step('工作树干净核对(构建产物要对得上一个提交)');
  const allowDirty = process.env.DEPLOY_ALLOW_DIRTY === '1';
  let dirtyBypassed = 0;   // 真的绕过了几项 —— 成功输出要按它留痕
  {
    const g = spawnSync('git', ['status', '--porcelain', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
    // null = 不是 git 工作区,或这台机器上没有 git —— 与「干净」区分开,不混成同一个结论
    const dirty = g.status === 0 ? decideDirty(g.stdout ?? '', { allowDirty }) : null;
    // 进构建的那一堆才是拦的对象;`dirtyEntries` 只装它们
    const dirtyEntries = dirty ? dirty.build.map((e) => `${e.xy} ${e.path}`) : [];
    if (dirty === null) ok('不是 git 工作区,无法核对');
    else if (dirty.action === 'clean') ok();
    else if (dirty.action === 'warn') {
      // 只有不进构建的路径脏 —— 放行。**但必须把它们打出来并说清结论**:
      // 静默放行的话,人无从判断这次到底判了什么(与「不是 git 工作区」那一行同理)。
      ok(`${dirty.other.length} 项未提交,均不进构建`);
      for (const e of dirty.other.slice(0, 40)) console.log(`     ${e.xy} ${e.path}`);
      if (dirty.other.length > 40) console.log(`     …… 另有 ${dirty.other.length - 40} 项未列出`);
      console.log('   ↑ 这些路径不进构建,**本次构建的代码仍然对应 HEAD**(/api/health 不会带 -dirty)。');
      // test/ 单独提一句:它确实不进产物,但它是本次前置 `npm test` 的输入 ——
      // 「测试绿」这件事的依据是工作树里这份,不是提交里那份。
      const t = dirty.other.filter((e) => e.path.startsWith('test/')).length;
      if (t) console.log(`     其中 ${t} 项在 test/ —— 待会儿的前置 \`npm test\` 跑的是工作树里这份,不是提交里那份。`);
    }
    else if (dirty.action === 'bypass') { dirtyBypassed = dirtyEntries.length; ok(`已跳过(DEPLOY_ALLOW_DIRTY=1,${dirtyEntries.length} 项进构建的改动未提交)`); }
    else {
      // 脏路径拼进拒绝信息本身(而不是先 console.error 再 die)—— die 自己会打 ❌,
      // 两边各打一次的话输出里会出现两个 ❌,看起来像失败了两次。
      const shown = dirtyEntries.slice(0, 40).map((e) => `     ${e}`).join('\n');
      const more = dirtyEntries.length > 40 ? `\n     …… 另有 ${dirtyEntries.length - 40} 项未列出` : '';
      const otherNote = dirty.other.length
        ? `\n(另有 ${dirty.other.length} 项未提交改动不进构建,已放行,不必处理。)` : '';
      die(`有 ${dirtyEntries.length} 项**会进构建**的改动没提交 —— **实例没有停,线上仍在运行**。\n`
        + '这样构建出来的东西对应不上任何一个提交:出事时既回不去也查不回来,\n'
        + '而 /api/health 只会多一个 `-dirty` 后缀,没有人会去读它。\n'
        + `\n${shown}${more}\n${otherNote}\n`
        + '这些路径不一定都是你的 —— 这棵树上常有多个会话在写,先照着上面这份清单确认归属,\n'
        + '只提交自己动过的路径(禁 `git add -A`)。\n'
        + '确需带着未提交改动强行部署:DEPLOY_ALLOW_DIRTY=1 npm run deploy');
    }
  }

  const skipChecks = process.env.DEPLOY_SKIP_CHECKS === '1';
  step('前置检查(typecheck + 单测 + 文档生成)');
  if (skipChecks) {
    ok('已跳过(DEPLOY_SKIP_CHECKS=1)');
  } else {
    for (const [label, args] of [
      ['typecheck', ['run', 'typecheck']],
      ['单测', ['test']],
      ['文档生成', ['run', 'prebuild']],
    ]) {
      const c = spawnSync('npm', args, { cwd: root, encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
      if (c.status !== 0) {
        console.log('❌');
        console.error(c.stdout?.slice(-4000) ?? '');
        console.error(c.stderr?.slice(-4000) ?? '');
        // 「没跑完」(被杀 / 输出超上限 / 命令不存在)与「跑完了、没过」必须说成两句话
        die(precheckFailure(label, `npm ${args.join(' ')}`, c));
      }
    }
    ok();
  }

  // ── ① 停 ──────────────────────────────────────────────────────────────────
  step('停止本机 next 实例');
  let pids = nextPids();
  if (pids.length) {
    for (const p of pids) { try { process.kill(p, 'SIGTERM'); } catch { /* 已退出 */ } }
    for (let i = 0; i < 40 && nextPids().length; i++) await sleep(250);   // 最多等 10s
    for (const p of nextPids()) { try { process.kill(p, 'SIGKILL'); } catch { /* 已退出 */ } }
    await sleep(500);
  }
  // **硬闸**:还活着就绝不往下走。这一句就是上面那次事故的守卫 ——
  // 拆掉它(改成只打印警告),事故立刻可以重演。
  const alive = nextPids();
  if (alive.length) die(`仍有 next 进程存活:${alive.join(', ')}\n构建会破坏它们正在读的 .next。请手动处理后重试。`);
  ok(pids.length ? `停了 ${pids.length} 个` : '本来就没有');

  // ── ② 建 ──────────────────────────────────────────────────────────────────
  step('清理 .next');
  if (existsSync(`${root}.next`)) rmSync(`${root}.next`, { recursive: true, force: true });
  ok();

  step('构建(prisma generate + next build)');
  const b = spawnSync('npm', ['run', 'build'], { cwd: root, encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
  if (b.status !== 0) {
    console.log('❌');
    console.error(b.stdout?.slice(-4000) ?? '');
    console.error(b.stderr?.slice(-4000) ?? '');
    die(buildFailure(b));
  }
  const buildAt = statSync(`${root}.next/BUILD_ID`).mtimeMs;
  ok(new Date(buildAt).toLocaleTimeString());

  // ── ③ 起 ──────────────────────────────────────────────────────────────────
  step(`启动 :${PORT}`);
  mkdirSync(`${root}logs`, { recursive: true });
  const logFd = openSync(LOG, 'a'); // 追加:保留上一轮的排障线索,别每次重启就抹掉
  // TZ=UTC 由**部署脚本自己带**(ADR-42 批二 · 2026-08-12 实机补)。
  //
  // 原来只钉了两处:`ecosystem.config.js`(只对 pm2 起的进程有效)与 `.env.example`
  // (那是**模板**,谁的真 `.env` 也不会自动长出这一行)。而这台机器实际走的是
  // `npm run deploy` → `next start`,两处都不覆盖它 —— 于是上线后进程仍然跟着机器时区跑,
  // 而后台服务状况页照实挂了一条提醒。**「我钉了三处」不等于「我钉了在用的那处」。**
  //
  // `?? 'UTC'` 而不是写死:留一个显式覆盖的口子(排查时想复现某个时区的行为),
  // 同时保证「什么都不设」的默认落在 UTC 上。
  const srv = spawn('npm', ['run', 'start'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), TZ: process.env.TZ ?? 'UTC' },
    stdio: ['ignore', logFd, logFd], detached: true,
  });
  srv.unref();

  const t = Date.now();
  let up = false;
  while (Date.now() - t < 60_000) {
    try { const r = await fetch(`http://localhost:${PORT}/admin/login`, { redirect: 'manual' }); if (r.status < 500) { up = true; break; } }
    catch { /* 还没起来 */ }
    await sleep(500);
  }
  if (!up) die(`60s 内没起来 —— 看 ${LOG} 排查。`);
  ok();

  // ── ④ 顺序自证 ────────────────────────────────────────────────────────────
  // 光"起来了"不够:要证明**跑的是刚才那份构建**。进程启动必须晚于构建完成时间。
  const startedAt = Date.now();
  if (startedAt < buildAt) die('进程启动早于构建完成 —— 顺序错了,它跑的是旧构建。');
  console.log(`\n✅ 部署完成(${((Date.now() - t0) / 1000).toFixed(0)}s) · 构建 ${new Date(buildAt).toLocaleTimeString()} → 启动 ${new Date(startedAt).toLocaleTimeString()} · http://localhost:${PORT}`);
  console.log('   顺序已自证:验 → 停 → 建 → 起,实例读的是本次构建。');
  // **跳过前置检查要留在成功输出里** —— 只在失败时提醒的话,没人会知道这次部署没验过。
  if (skipChecks) console.log('   ⚠️ 本次跳过了前置检查(DEPLOY_SKIP_CHECKS=1)—— 这份构建没跑过 typecheck 与单测。');
  // 同理:**真的带着未提交改动发了**这件事必须留在成功输出里。只在拒绝时说的话,
  // 绕过之后就再也看不出这份构建对应不上任何提交 —— 那正是本闸要拦的那个形态。
  if (dirtyBypassed) console.log(`   ⚠️ 本次带着 ${dirtyBypassed} 项**进构建**的未提交改动部署(DEPLOY_ALLOW_DIRTY=1)—— 这份构建对应不上任何提交,/api/health 会带 -dirty 后缀。`);
}

main().catch((e) => { console.error(e); process.exit(1); });
