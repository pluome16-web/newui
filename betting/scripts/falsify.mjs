#!/usr/bin/env node
// 证伪一键跑:临时改一处生产代码 → 跑一条窄测试 → 无论成败都原样恢复并逐字节核对。
//
// 用法:
//   node scripts/falsify.mjs --name <证伪名> --file <被改文件> --find <原文> --replace <改成什么> \
//     --run "<测试命令>" --log <日志路径> [--cwd <跑测试的目录>]
//   例:node scripts/falsify.mjs --name 边界 --file src/lib/snapshotAgeSpec.ts --find '< 60_000' --replace '<= 60_000' \
//        --run 'npx tsx --test test/snapshotAgeSpec.test.ts' --log /tmp/x/falsify-边界.log
//
// ── 为什么有这一份 ──────────────────────────────────────────────────────────
// 对账优化战役 12 张卡里 7 张各自手写了一份 falsify.sh(备份 → python 替换 → 跑 → cp 回去)。
// 手写版的共同漏洞:Ctrl-C / 进程被杀时 cp 那一行不执行,生产代码带着变异留在工作树里,而下一次跑测试是绿是红都说明不了什么。
//
// ── 口径 ────────────────────────────────────────────────────────────────────
// ① 原文必须恰好命中 1 次,否则不改、退出码 3 —— 命中 0 次是写错了,命中多次是改哪一处说不清。
// ② 备份两份:内存里一份用于恢复,磁盘上一份(`<日志>.backup`)只给 kill -9 之后人工恢复用;
//    开跑前发现上一轮的磁盘备份还在,说明上一轮没恢复成,拒跑(退出码 3),先人工处理。
// ③ 恢复在 finally 语义里做:测试红 / 绿 / 命令起不来 / Ctrl-C / SIGTERM / 本脚本自己抛异常,都走同一个 restore(),
//    恢复后逐字节比对,结果写进日志。恢复成功退出码 0,恢复失败退出码 2 并大声报错。**测试红了不影响本脚本退出码**,
//    结论看日志末两行:`VERDICT=…` 与 `EXIT=<测试命令退出码>`(被信号打断时为 128+信号值)。
// ④ `--run` 不许是全量单测(`npm test` / `test/*.test.ts` / 重活闸):证伪只该跑盯着这处改动的那一条,
//    拿全量做证伪既慢,又会被无关的红混进结论。
// ⑤ 测试命令放进独立进程组,中断时整组转发信号(否则 sh → tsx → node 的孙进程会被留下来继续跑)。

import { readFileSync, writeFileSync, existsSync, unlinkSync, mkdirSync, createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:os';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXIT_OK = 0;
export const EXIT_RESTORE_FAILED = 2;
export const EXIT_REFUSED = 3;
export const EXIT_USAGE = 64;

export const VERDICT_RED = 'VERDICT=证伪成立(测试红了)';
export const VERDICT_GREEN = 'VERDICT=证伪不成立(测试仍绿)';

const REQUIRED = ['name', 'file', 'find', 'replace', 'run', 'log'];
const OPTIONAL = ['cwd'];

/**
 * 解析命令行;缺参数或认不出的参数返回 { error }。`--replace ''`(删掉原文)是合法的。
 * @returns {{ error?: string, name?: string, file?: string, find?: string, replace?: string, run?: string, log?: string, cwd?: string }}
 */
export function parseFalsifyArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--([a-z]+)$/.exec(argv[i]);
    if (!m || ![...REQUIRED, ...OPTIONAL].includes(m[1])) return { error: `认不出的参数:${argv[i]}` };
    if (i + 1 >= argv.length) return { error: `--${m[1]} 后面缺值` };
    out[m[1]] = argv[i + 1];
    i += 1;
  }
  const missing = REQUIRED.filter((k) => out[k] === undefined || (k !== 'replace' && out[k] === ''));
  if (missing.length) return { error: `缺参数:${missing.map((k) => `--${k}`).join(' ')}` };
  if (out.find === out.replace) return { error: '--find 与 --replace 相同,等于没改' };
  return out;
}

/** 原文在文本里出现几次(不重叠计数)。 */
export function countOccurrences(text, find) {
  if (!find) return 0;
  let n = 0;
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) n += 1;
  return n;
}

/** 这条命令是不是全量单测。证伪只许跑单文件单测或单条 E2E。 */
export function isFullSuiteCommand(cmd) {
  const c = String(cmd);
  return /\bnpm\s+(run\s+)?test\b/.test(c) || /test\/\*/.test(c) || /heavy-gate/.test(c);
}

/** 变异前后的差异:只列被改的那几行,带行号。纯函数,供日志用。 */
export function changeDiff(original, find, replace) {
  const at = original.indexOf(find);
  const lineStart = original.lastIndexOf('\n', at - 1) + 1;
  const endIdx = original.indexOf('\n', at + find.length);
  const lineEnd = endIdx < 0 ? original.length : endIdx;
  const before = original.slice(lineStart, lineEnd);
  const after = before.slice(0, at - lineStart) + replace + before.slice(at - lineStart + find.length);
  const firstLine = original.slice(0, lineStart).split('\n').length;
  const minus = before.split('\n').map((l, i) => `-${String(firstLine + i).padStart(5)}| ${l}`);
  const plus = after.split('\n').map((l, i) => `+${String(firstLine + i).padStart(5)}| ${l}`);
  return [...minus, ...plus].join('\n');
}

/**
 * 测试命令的退出情况 → 日志末两行。code 为 null 时看 signal;起不来(127/126)与被打断都不下「成立 / 不成立」的结论。
 * @param {{ code?: number | null, signal?: string | null, spawnError?: boolean }} r
 */
export function verdictLines({ code, signal, spawnError }) {
  if (spawnError) return ['VERDICT=判不了(测试命令起不来)', 'EXIT=127'];
  if (signal) {
    const exit = 128 + (constants.signals[signal] ?? 0);
    return [`VERDICT=判不了(测试被 ${signal} 打断,没跑完)`, `EXIT=${exit}`];
  }
  if (code === 127 || code === 126) return ['VERDICT=判不了(测试命令起不来)', `EXIT=${code}`];
  return [code === 0 ? VERDICT_GREEN : VERDICT_RED, `EXIT=${code}`];
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function main() {
  const a = parseFalsifyArgs(process.argv.slice(2));
  if (a.error) {
    console.error(`falsify: ${a.error}`);
    console.error('用法:node scripts/falsify.mjs --name <名> --file <文件> --find <原文> --replace <新文> --run "<命令>" --log <日志> [--cwd <目录>]');
    process.exit(EXIT_USAGE);
  }
  if (isFullSuiteCommand(a.run)) {
    console.error('falsify: --run 不许是全量单测(npm test / test/*.test.ts / 重活闸),只跑盯着这处改动的单文件单测或单条 E2E');
    process.exit(EXIT_USAGE);
  }
  const file = resolve(a.file);
  const logPath = resolve(a.log);
  const backupPath = `${logPath}.backup`;
  const cwd = a.cwd ? resolve(a.cwd) : process.cwd();

  if (existsSync(backupPath)) {
    console.error(`falsify: 上一轮的磁盘备份还在(${backupPath}),说明上一轮没恢复成。先核对 ${file} 再删掉这份备份,本轮不跑`);
    process.exit(EXIT_REFUSED);
  }
  let original;
  try { original = readFileSync(file); } catch (e) {
    console.error(`falsify: 读不到被改文件 ${file}(${e.code ?? e.message})`);
    process.exit(EXIT_REFUSED);
  }
  const text = original.toString('utf8');
  const hits = countOccurrences(text, a.find);
  if (hits !== 1) {
    console.error(`falsify: 原文在 ${a.file} 里命中 ${hits} 次,必须恰好 1 次 —— 没有改动任何文件`);
    process.exit(EXIT_REFUSED);
  }

  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, '');
  const log = (s) => writeFileSync(logPath, `${s}\n`, { flag: 'a' });
  log(`# 证伪:${a.name}`);
  log(`# 时间:${new Date().toISOString()}`);
  log(`# 被改文件:${file}`);
  log(`# 改前 sha256=${sha(original)}`);
  log(`# 磁盘备份:${backupPath}(kill -9 之后人工恢复用;正常结束会删掉)`);
  log(`# 测试命令(cwd=${cwd}):${a.run}`);
  log('── 变异 ──');
  log(changeDiff(text, a.find, a.replace));

  writeFileSync(backupPath, original);
  let restored = null;
  const restore = () => {
    if (restored !== null) return restored;
    try {
      writeFileSync(file, original);
      const back = readFileSync(file);
      restored = back.equals(original);
      log('── 恢复 ──');
      log(restored ? `恢复核对:逐字节一致(sha256=${sha(back)})` : `恢复核对:不一致!现 sha256=${sha(back)},应为 ${sha(original)}`);
      if (restored) unlinkSync(backupPath);
    } catch (e) {
      restored = false;
      try { log(`── 恢复 ──\n恢复失败:${e.message}`); } catch { /* 日志也写不了,下面 stderr 兜底 */ }
    }
    if (!restored) console.error(`\n!!! falsify: ${file} 没有恢复成原样 !!!\n    磁盘备份在 ${backupPath},请立刻人工核对并 cp 回去\n`);
    return restored;
  };
  const finish = (result) => {
    const ok = restore();
    const [verdict, exit] = verdictLines(result);
    log(verdict);
    log(exit);
    console.log(`${verdict}\n${exit}\n日志:${logPath}`);
    process.exit(ok ? EXIT_OK : EXIT_RESTORE_FAILED);
  };

  try {
    writeFileSync(file, text.replace(a.find, () => a.replace));
  } catch (e) {
    log(`变异写入失败:${e.message}`);
    finish({ spawnError: true });
  }
  log('── 测试输出 ──');

  const out = createWriteStream(logPath, { flags: 'a' });
  let ended = false; // 'error' 与 'close' 可能先后都来,只收一次尾
  const endThen = (tail, result) => {
    if (ended) return;
    ended = true;
    out.end(tail, () => finish(result));
  };
  let child;
  try {
    child = spawn(a.run, { shell: true, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    endThen(`命令起不来:${e.message}\n`, { spawnError: true });
    return;
  }
  for (const s of [child.stdout, child.stderr]) {
    s.on('data', (d) => { out.write(d); process.stdout.write(d); });
  }

  let interrupted = null;
  const onSignal = (sig) => {
    if (interrupted) { // 第二次:不再等测试进程,立刻恢复
      finish({ signal: interrupted });
      return;
    }
    interrupted = sig;
    console.error(`\nfalsify: 收到 ${sig},转发给测试进程组并恢复被改文件…`);
    try { process.kill(-child.pid, sig); } catch { /* 进程组已经没了 */ }
    setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已退出 */ }
      finish({ signal: sig });
    }, 10_000).unref();
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, onSignal);
  process.on('uncaughtException', (e) => {
    console.error(`falsify: 自身异常 ${e.stack ?? e}`);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已退出 */ }
    finish({ spawnError: true });
  });

  child.on('error', (e) => endThen(`命令起不来:${e.code ?? e.message}\n`, { spawnError: true }));
  child.on('close', (code, signal) => endThen('', interrupted ? { signal: interrupted } : { code, signal }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
