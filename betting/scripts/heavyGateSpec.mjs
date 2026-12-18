// 本机「重活」排队闸的判定口径,只有这一份(无 IO)—— 占端口、起子进程那一半在 `heavy-gate.mjs`。
//
// ── 缘起(2026-09-14 PO 定)──────────────────────────────────────────────────
// 盘点后的任务各在自己的 worktree 里并行,收尾都要跑全量单测 / typecheck / 构建。
// 本机 10 核 16GB,常驻程序(几个 Claude 会话、Chrome、Postgres、next-server)已占约 8.7GB,
// 交换区 12GB+ 常年满着。当天实测:一套全量跑到一半,另一个会话也开跑全量,
// 负载从约 10 冲到 40–52 —— 不是慢一倍,是一起换页、谁都跑不动。
// 所以重活**排队**:本机同一时刻只跑一件(槽位 1,PO 定)。
//
// ── 为什么锁是「占一个本机端口」,而不是目录锁 / 文件锁 ──────────────────────
// 目录锁要自己判「持锁的进程死了没」,而「判定过期 → 删掉 → 再抢」那一下有竞态:
// 两个等待者同时判定过期,后删的那个会把前一个**刚抢到**的锁删掉,于是两个人同时持锁。
// 端口由内核保证同一时刻只有一个进程占住,进程一死(含 kill -9)立刻释放 ——
// 没有「过期锁」这个状态,也就没有那个竞态。持锁方顺便在端口上应答自己是谁,排队的人看得见在等谁。
//
// ── 三条口径 ─────────────────────────────────────────────────────────────────
// ① **闸挂不上就不排队、直接跑,并且说出来**(fail-open)。它管的是快慢,不是对错 ——
//    为了排队把一次单测挡住不跑,比两套单测撞车更糟。
// ② **排队超时 = 命令没有运行,退出码 75**,与「跑了、没过」分开。Claude 的一次命令调用最长
//    10 分钟,排队加运行会超;超时被杀的话,调用方看到的形态和「测试红了」一模一样。
// ③ **嵌套不再排队**:闸给子进程带上 `HEAVY_GATE_HELD`,子进程里再调闸直接跑。
//    槽位是 1,不这么做的话「部署前置检查里跑 npm test」这类嵌套会自己等自己,永远等不到。

export const GATE_ID = 'betting-saas-heavy-gate/1';
export const DEFAULT_PORT = 47831;
export const DEFAULT_MAX_WAIT_S = 420;
export const EXIT_QUEUE_TIMEOUT = 75;
export const EXIT_USAGE = 64;
/** 子进程起不来(ENOENT 等):与「排队超时」同样是「命令没有运行」,但成因不同,退出码沿用系统惯例 127 */
export const EXIT_COMMAND_NOT_FOUND = 127;
export const WAIT_REPORT_EVERY_MS = 30_000;
/** 端口上有程序、但连着几次都不应答:判定为别的程序占着,不再等它 */
export const SILENT_PROBES_BEFORE_FOREIGN = 3;

const USAGE = '用法:node scripts/heavy-gate.mjs <名称> -- <命令> [参数…]';

/** 命令行 → { label, cmd, args };不合法返回 { error } */
export function parseGateArgs(argv) {
  const sep = argv.indexOf('--');
  if (sep !== 1 || !argv[0] || sep === argv.length - 1) return { error: USAGE };
  return { label: argv[0], cmd: argv[sep + 1], args: argv.slice(sep + 2) };
}

/**
 * 环境变量 → 这一次怎么跑。
 * mode: 'gate' 排队 · 'off' 显式关闭 · 'nested' 已在闸内(不再排队)
 * 值写错一律报错,不猜默认值 —— 写错的端口静默退回默认值,会让人以为自己隔离了。
 */
export function gateConfig(env) {
  const off = env.HEAVY_GATE;
  if (off !== undefined && off !== '' && off !== 'off') {
    return { error: `HEAVY_GATE 只认 off(关闭排队),收到「${off}」` };
  }
  const port = env.HEAVY_GATE_PORT ? Number(env.HEAVY_GATE_PORT) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { error: `HEAVY_GATE_PORT 要是 1024–65535 的整数,收到「${env.HEAVY_GATE_PORT}」` };
  }
  const waitS = env.HEAVY_GATE_MAX_WAIT_S ? Number(env.HEAVY_GATE_MAX_WAIT_S) : DEFAULT_MAX_WAIT_S;
  if (!Number.isInteger(waitS) || waitS < 0) {
    return { error: `HEAVY_GATE_MAX_WAIT_S 要是不小于 0 的整数秒,收到「${env.HEAVY_GATE_MAX_WAIT_S}」` };
  }
  const mode = off === 'off' ? 'off' : env.HEAVY_GATE_HELD ? 'nested' : 'gate';
  return { mode, port, maxWaitMs: waitS * 1000 };
}

/** 持锁方在端口上应答的内容 */
export function holderPayload({ label, cwd, pid, startedAt }) {
  return JSON.stringify({ gate: GATE_ID, label, cwd, pid, startedAt });
}

/** 端口上读到的内容 → 持锁方信息;不是本闸的应答返回 null */
export function parseHolder(text) {
  try {
    const v = JSON.parse(text);
    return v && v.gate === GATE_ID && typeof v.label === 'string' ? v : null;
  } catch {
    return null;
  }
}

function shortCwd(cwd) {
  return String(cwd).split('/').filter(Boolean).slice(-2).join('/');
}

export function describeHolder(info, nowMs) {
  const ran = Math.max(0, Math.round((nowMs - info.startedAt) / 1000));
  return `「${info.label}」(${shortCwd(info.cwd)},pid ${info.pid},已跑 ${ran}s)`;
}

export function waitingLine(label, holderDesc, waitedMs, maxWaitMs) {
  return `[重活闸] 「${label}」排队中:前面是${holderDesc}。已等 ${Math.round(waitedMs / 1000)}s,最长等 ${Math.round(maxWaitMs / 1000)}s。`;
}

export function timeoutMessage(label, holderDesc, waitedMs) {
  return `[重活闸] 排队超时:等了 ${Math.round(waitedMs / 1000)}s,前面仍是${holderDesc}。`
    + `「${label}」没有运行 —— 退出码 ${EXIT_QUEUE_TIMEOUT} 表示没跑,不是没过。稍后单独再跑一次。`;
}

/** 命令起不来(ENOENT 等)的话术:点名命令与系统报错,并说清这是「没跑」不是「没过」 */
export function commandNotFoundMessage(cmd, errMessage) {
  return `[重活闸] 起不来「${cmd}」:${errMessage} —— 退出码 ${EXIT_COMMAND_NOT_FOUND} 表示命令没有运行,不是没过。`;
}

export function foreignPortMessage(port) {
  return `[重活闸] 端口 ${port} 被别的程序占着(不是本闸),这次不排队直接跑。要换端口:HEAVY_GATE_PORT=<端口>。`;
}

/** 轮询间隔带抖动,免得几个等待者踩着同一拍抢 */
export function pollDelayMs(rand) {
  return 1500 + Math.floor(rand * 1000);
}
