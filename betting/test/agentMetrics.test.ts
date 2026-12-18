import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';

// D-399 / TM1:子代理运行数据采集脚本(scripts/agentMetrics.py)的自证用例。
//
// ## 为什么需要这些用例
//
// 这是一个「量测类」工具——它的产出(墙钟、工具调用数……)会被写进台账、拿去跟历史基线比,
// 供以后判断某个任务是不是异常。如果这把尺子本身量错了,错误不会红一次就被抓到,
// 而是会静默地把错数字铺进台账、再被后续复盘当真——这比「没有这把尺子」更危险。
// 所以正式版必须先证明:① 对真实数据算出的数字与人已经核对过的完成通知吻合;
// ② 去重不重复且内容是真实重算出来的,不是复制上一次的缓存;③ 记录目录缺失或
// 格式走样时会明确报错退出,而不是悄悄给一张看起来正常、实际是空/错的表。
//
// 用真实会话记录的用例依赖这台机器上 ~/.claude/projects 的历史记录。判断是**逐条**的:
// 用例点名的那几个子代理的记录只要缺一条就整条跳过(skip 原因里列出缺的是谁),不算失败 ——
// 它验证的是「记录在时脚本读得对」。只看整个目录在不在是不够的:目录一直在,单条记录会被
// 滚动清理(约 25–30 天),那样用例会无故变红(2026-09-27 PO 定改逐条)。

const SCRIPT = path.join(process.cwd(), 'scripts', 'agentMetrics.py');
const REAL_RECORDS_DIR = path.join(homedir(), '.claude', 'projects', '-Users-luckin-Documents-AI-betting-saas');
const HAS_REAL_RECORDS = existsSync(REAL_RECORDS_DIR);

/** 返回 agentIds 里在 recordsDir 下找不到会话记录(<会话>/subagents/agent-<id>.jsonl)的那些。 */
function missingRecords(recordsDir: string, agentIds: string[]): string[] {
  if (!existsSync(recordsDir)) return [...agentIds];
  const sessions = readdirSync(recordsDir);
  return agentIds.filter((id) => !sessions.some((d) => existsSync(path.join(recordsDir, d, 'subagents', `agent-${id}.jsonl`))));
}
function skipIfMissing(agentIds: string[]): false | string {
  const miss = missingRecords(REAL_RECORDS_DIR, agentIds);
  return miss.length ? `本机缺这几条会话记录(CI / 干净 checkout / 已被滚动清理),跳过:${miss.join('、')}` : false;
}

const TW_AGENTS = { tw1: 'a64fcfbbd0e25a9e7', tw2: 'a6a32a03eb72a7635', tw3: 'af6e033761bb4f179', tw4: 'aa183097053277e88' };

type RunResult = { status: number; stdout: string; stderr: string };

/** 没有 --cards-root 时脚本默认读本仓库的任务卡;夹具用例一律指向一个空目录,免得被真实卡文件干扰。 */
const EMPTY_CARDS_ROOT = mkdtempSync(path.join(tmpdir(), 'agentMetrics-nocards-'));
process.on('exit', () => rmSync(EMPTY_CARDS_ROOT, { recursive: true, force: true }));

function run(args: string[], cwd?: string): RunResult {
  // spawnSync(不是 execFileSync)——原因:execFileSync 只在非 0 退出时才把 stderr 捕进返回值,
  // 成功时 stderr 默认继承给父进程(印到终端,拿不到字符串)。这里两种情况都要断言 stderr 内容
  // (成功时断言「新增 N 条」,失败时断言「前置断言失败」点名字段),所以两条路径都要能拿到 stderr。
  const r = spawnSync('python3', [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: cwd || process.cwd(),
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** 用 python3 自带的 csv 模块把 CSV 读成 JSON——避免在 JS 里重写一份 CSV 解析(含转义)逻辑。 */
function readCsvRows(csvPath: string): Record<string, string>[] {
  const out = execFileSync('python3', [
    '-c',
    `import csv,json,sys; print(json.dumps(list(csv.DictReader(open(sys.argv[1], encoding='utf-8')))))`,
    csvPath,
  ], { encoding: 'utf8' });
  return JSON.parse(out);
}

/** 造一个格式良好的最小子代理记录夹具:<dir>/<session>/subagents/agent-<id>.{meta.json,jsonl} */
function writeGoodFixture(recordsDir: string, agentId: string, opts?: { description?: string }) {
  const sessDir = path.join(recordsDir, 'session-selftest', 'subagents');
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(path.join(sessDir, `agent-${agentId}.meta.json`), JSON.stringify({
    agentType: 'general-purpose',
    description: opts?.description ?? '自证夹具:去重与内容核对',
  }));
  const lines = [
    { timestamp: '2026-01-01T00:00:00Z', type: 'user', message: { content: '这是 T1 档任务,详见 docs/campaigns/2026-01-01-测试战役/task-01-占位.md' } },
    { timestamp: '2026-01-01T00:00:05Z', type: 'assistant', message: { id: 'msg_1', model: 'claude-test', usage: { output_tokens: 100, input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 10 }, content: [{ type: 'tool_use', id: 'tool_1', name: 'Bash', input: { command: 'echo hi' } }] } },
    { timestamp: '2026-01-01T00:00:10Z', type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: 'hi' }] } },
    { timestamp: '2026-01-01T00:01:00Z', type: 'assistant', message: { id: 'msg_2', model: 'claude-test', usage: { output_tokens: 10, input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, content: [{ type: 'text', text: 'done' }] } },
  ];
  writeFileSync(path.join(sessDir, `agent-${agentId}.jsonl`), lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
}

/** 把 --collect 打印到标准输出的 CSV 读成 JSON。 */
function parseCsvStdout(stdout: string): Record<string, string>[] {
  const out = execFileSync('python3', ['-c', `import csv,json,sys,io; print(json.dumps(list(csv.DictReader(io.StringIO(sys.stdin.read())))))`], {
    input: stdout, encoding: 'utf8',
  });
  return JSON.parse(out);
}

type Ev = Record<string, unknown>;
function writeEventsFixture(recordsDir: string, agentId: string, events: Ev[]) {
  const sessDir = path.join(recordsDir, 'session-events', 'subagents');
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(path.join(sessDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: agentId }));
  writeFileSync(path.join(sessDir, `agent-${agentId}.jsonl`), events.map((o) => JSON.stringify(o)).join('\n') + '\n');
}
const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + min * 60_000).toISOString();
const asst = (min: number, id: string, content: Ev[]): Ev => ({ timestamp: at(min), type: 'assistant', message: { id, model: 'claude-test', usage: {}, content } });
const toolUse = (id: string): Ev => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'echo hi' } });
const toolResult = (min: number, id: string): Ev => ({ timestamp: at(min), type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const userText = (min: number, text: string, extra?: Ev): Ev => ({ timestamp: at(min), type: 'user', message: { content: text }, ...extra });

/** 造一份「记录格式已变」的夹具:所有事件都没有 type 字段(原字段被改名的模拟)。 */
function writeMalformedFixture(recordsDir: string, agentId: string) {
  const sessDir = path.join(recordsDir, 'session-bad', 'subagents');
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(path.join(sessDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: '格式已变的记录' }));
  const lines = Array.from({ length: 5 }, (_, i) => ({ timestamp: `2026-09-21T10:0${i}:00Z`, kind: 'msg', role: 'model' }));
  writeFileSync(path.join(sessDir, `agent-${agentId}.jsonl`), lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
}

// ---------------------------------------------------------------------------
// 正例① 真实数据:TW1/TW2/TW3/TW4 的工具调用数必须与完成通知逐个吻合。
// ---------------------------------------------------------------------------

test('正例①:真实会话记录里 TW1/TW2/TW3/TW4 的工具调用数与完成通知吻合(188/153/232/201)', {
  skip: skipIfMissing(Object.values(TW_AGENTS)),
}, () => {
  const r = run(['--collect']);
  assert.equal(r.status, 0, `--collect 对真实记录目录应该成功,stderr: ${r.stderr}`);
  const rows = execFileSync('python3', ['-c', `import csv,json,sys,io; print(json.dumps(list(csv.DictReader(io.StringIO(sys.stdin.read())))))`], {
    input: r.stdout, encoding: 'utf8',
  });
  const parsed: Record<string, string>[] = JSON.parse(rows);
  const expected: Record<string, number> = { tw1: 188, tw2: 153, tw3: 232, tw4: 201 };
  for (const [task, calls] of Object.entries(expected)) {
    const row = parsed.find((x) => x.task === task);
    assert.ok(row, `没找到 task=${task} 的行 —— 说明完成通知里引用的那次子代理运行的记录已经被清理或解析不出来了`);
    assert.equal(Number(row!.tool_calls), calls, `${task} 的 tool_calls 应为 ${calls}(完成通知里的数字),脚本算出来是 ${row!.tool_calls}`);
  }
});

// ---------------------------------------------------------------------------
// 正例② 去重:同一个 agent_id 反复跑两次不重复,且落盘内容与独立重算的结果一致。
// ---------------------------------------------------------------------------

test('正例②:--collect --out-dir 按 agent_id 去重追加,反复跑不产生重复行,内容与重算结果一致', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-records-'));
  const outDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-out-'));
  try {
    writeGoodFixture(recordsDir, 'dedupcase01');

    const r1 = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT, '--out-dir', outDir]);
    assert.equal(r1.status, 0, `第一次 --collect 应该成功,stderr: ${r1.stderr}`);
    assert.match(r1.stderr, /新增 1 条,已有 0 条/, '第一次跑应写入新增 1 条');

    const csvPath = path.join(outDir, '2026-01.csv');
    assert.ok(existsSync(csvPath), `应该按开始日期的月份生成 ${csvPath}`);
    let rows = readCsvRows(csvPath);
    assert.equal(rows.length, 1, `第一次跑之后应该恰好 1 行数据,实际 ${rows.length} 行`);
    const row1 = rows[0];
    assert.equal(row1.agent_id, 'dedupcase01');
    assert.equal(row1.campaign, '2026-01-01-测试战役');
    assert.equal(row1.task, '01');
    assert.equal(row1.tier, 'T1');
    assert.equal(row1.tier_source, 'prompt');
    assert.equal(row1.idle_min, '0.0', '没有续跑停顿,等待应为 0');
    assert.equal(row1.active_min, row1.wall_min, '没有等待时干活 = 墙钟');
    assert.equal(Number(row1.model_calls), 2, '两条不同 message.id 的 assistant 消息应去重计为 2 次模型调用');
    assert.equal(Number(row1.tool_calls), 1, '一个 tool_use 块应计为 1 次工具调用');
    assert.match(row1.start, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'start 应是 YYYY-MM-DD HH:MM 格式(不断言具体时区落点)');

    // 反复跑第二次:不应产生第二行。
    const r2 = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT, '--out-dir', outDir]);
    assert.equal(r2.status, 0, `第二次 --collect 应该成功,stderr: ${r2.stderr}`);
    assert.match(r2.stderr, /新增 0 条,已有 1 条/, '第二次跑应该识别出 agent_id 已存在,不新增');

    rows = readCsvRows(csvPath);
    assert.equal(rows.length, 1, `反复跑两次之后文件里应该仍然恰好 1 行,实际 ${rows.length} 行(说明去重被打破)`);
    const row2 = rows[0];
    assert.deepEqual(row2, row1, '第二次跑之后这一行的内容应该与第一次完全一致(去重不应该悄悄改内容)');

    // 独立重算一次(不落盘,只打印),验证落盘的这一行确实等于「当前真实值」,不是某种过期缓存。
    const rFresh = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT]);
    assert.equal(rFresh.status, 0);
    const freshRows = execFileSync('python3', ['-c', `import csv,json,sys,io; print(json.dumps(list(csv.DictReader(io.StringIO(sys.stdin.read())))))`], {
      input: rFresh.stdout, encoding: 'utf8',
    });
    const freshParsed: Record<string, string>[] = JSON.parse(freshRows);
    assert.equal(freshParsed.length, 1);
    assert.deepEqual(freshParsed[0], row2, '台账里落盘的这一行应该与独立重新解析同一份记录得到的结果一致');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 反例① 目录不存在 / 是空目录:必须非 0 退出,不许给空表。
// ---------------------------------------------------------------------------

test('反例①a:记录目录不存在 → 非 0 退出,不许静默给空表', () => {
  const missing = path.join(tmpdir(), 'agentMetrics-does-not-exist-' + Date.now());
  const r = run(['--collect', '--records-dir', missing]);
  assert.notEqual(r.status, 0, '目录不存在时退出码必须非 0');
  assert.match(r.stderr, /前置断言失败/, '应该报出「前置断言失败」而不是别的报错或空输出');
  assert.equal(r.stdout, '', '不许在退出码非 0 的同时还打印一张看似正常的表');
});

test('反例①b:记录目录存在但是空目录 → 非 0 退出,不许静默给空表', () => {
  const empty = mkdtempSync(path.join(tmpdir(), 'agentMetrics-empty-'));
  try {
    const r = run(['--collect', '--records-dir', empty]);
    assert.notEqual(r.status, 0, '空目录时退出码必须非 0');
    assert.match(r.stderr, /前置断言失败/);
    assert.equal(r.stdout, '');
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 反例② 记录格式变了(字段被改名):必须非 0 退出,且点名是哪个字段对不上。
// ---------------------------------------------------------------------------

test('反例②:记录里所有事件都没有 type 字段(格式已变)→ 非 0 退出,报错点名 type 字段', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-badschema-'));
  try {
    writeMalformedFixture(recordsDir, 'badformat01');
    const r = run(['--collect', '--records-dir', recordsDir]);
    assert.notEqual(r.status, 0, '格式对不上预期时退出码必须非 0');
    assert.match(r.stderr, /前置断言失败/);
    assert.match(r.stderr, /type/, '报错必须点名是 type 字段对不上,不能只说「解析失败」这种含糊的话');
    assert.equal(r.stdout, '', '不许吞掉异常继续跑出一份看似正常的表');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// --review:数据 → 异常 → 建议 → 需要 PO 定的事,四段都要有;--write 落盘内容与打印一致。
// ---------------------------------------------------------------------------

test('--review 默认只打印,能跑出数据/异常/建议/需要 PO 定的事四段', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-review-'));
  const cwd = mkdtempSync(path.join(tmpdir(), 'agentMetrics-cwd-'));
  try {
    writeGoodFixture(recordsDir, 'reviewcase01');
    const r = run(['--review', '--records-dir', recordsDir, '--since', '2026-01-01', '--until', '2026-01-02'], cwd);
    assert.equal(r.status, 0, `--review 应该成功,stderr: ${r.stderr}`);
    for (const heading of ['## 数据', '## 异常', '## 建议', '## 需要 PO 定的事', '## 明细']) {
      assert.ok(r.stdout.includes(heading), `--review 的输出应该包含「${heading}」这一段,实际输出:\n${r.stdout}`);
    }
    assert.ok(!existsSync(path.join(cwd, 'docs', 'metrics')), '不带 --write 时不应该创建任何文件(这是原型本来的默认行为,正式版沿用)');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('--review --write 落盘 docs/metrics/review-<日期>.md,内容与打印一致', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-review-write-'));
  const cwd = mkdtempSync(path.join(tmpdir(), 'agentMetrics-cwd-write-'));
  try {
    writeGoodFixture(recordsDir, 'reviewcase02');
    const r = run(['--review', '--records-dir', recordsDir, '--since', '2026-01-01', '--until', '2026-01-02', '--write'], cwd);
    assert.equal(r.status, 0, `--review --write 应该成功,stderr: ${r.stderr}`);
    // ⚠️ 本地日期,**不是** `toISOString()`(那是 UTC)。脚本用的是 `datetime.date.today()`,
    // 也就是本地日期 —— 两边取法不同的话,UTC+8 下每天 00:00–08:00 这八个小时里
    // 本地已经是新的一天而 UTC 还是昨天,这条必红。2026-09-23 刚过零点时实撞
    // (整个白天都绿,跨零点就红)。判据:**测试要问的「今天」必须与被测对象的「今天」同一个定义。**
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const writtenPath = path.join(cwd, 'docs', 'metrics', `review-${today}.md`);
    assert.ok(existsSync(writtenPath), `应该生成 ${writtenPath}`);
    const written = readFileSync(writtenPath, 'utf8');
    assert.equal(written, r.stdout, '落盘的内容应该与打印到标准输出的内容完全一致');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2026-09-25 三处修正:档位从任务卡取 · 干活 / 等待拆开 · 找不到卡不报错。
// ---------------------------------------------------------------------------

test('卡文件取档:提示词只给卡路径(带 C 档字样)时,读卡里的 T 档,且 T 档优先于 A/B/C 档', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-card-'));
  const cardsRoot = mkdtempSync(path.join(tmpdir(), 'agentMetrics-cardsroot-'));
  try {
    const card = path.join(cardsRoot, 'docs', 'campaigns', '2026-01-01-测试战役', 'task-04-差错台页面.md');
    mkdirSync(path.dirname(card), { recursive: true });
    writeFileSync(card, '# T4 · 差错台页面\n\n> 验证深度 T3 档(碰资金口径)。\n');
    writeEventsFixture(recordsDir, 'cardtier01', [
      userText(0, '完整读一遍任务卡 `docs/campaigns/2026-01-01-测试战役/task-04-差错台页面.md`,读 change-discipline(C 档要求)'),
      asst(1, 'm1', [toolUse('t1')]), // 至少一次工具调用,否则撞上脚本「过半记录无工具调用」的前置断言
      toolResult(2, 't1'),
    ]);
    const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', cardsRoot]);
    assert.equal(r.status, 0, r.stderr);
    const [row] = parseCsvStdout(r.stdout);
    assert.equal(row.task, '04');
    assert.equal(row.tier, 'T3', '提示词里只有 C 档、卡里有 T3 档 → T 档优先,取 T3');
    assert.equal(row.tier_source, 'card');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
    rmSync(cardsRoot, { recursive: true, force: true });
  }
});

test('找不到卡文件:档位写「-」、tier_source 写「-」,不报错', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-nocard-'));
  try {
    writeEventsFixture(recordsDir, 'nocard01', [
      userText(0, '读任务卡 docs/campaigns/2026-01-01-测试战役/task-99-不存在.md 照做'),
      asst(1, 'm1', [toolUse('t1')]), // 至少一次工具调用,否则撞上脚本「过半记录无工具调用」的前置断言
      toolResult(2, 't1'),
    ]);
    const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT]);
    assert.equal(r.status, 0, `卡文件读不到不许报错退出,stderr: ${r.stderr}`);
    const [row] = parseCsvStdout(r.stdout);
    assert.equal(row.tier, '-');
    assert.equal(row.tier_source, '-');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
  }
});

test('续跑等待拆分:停下到外来消息之间算等待;压缩摘要、后台完成通知、工具执行都算干活', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-idle-'));
  try {
    writeEventsFixture(recordsDir, 'idlesplit01', [
      userText(0, '做第①段,做完停下等通知'),
      asst(1, 'm1', [toolUse('t1')]),
      toolResult(21, 't1'), // 工具执行 20 分钟(含重活闸排队):干活
      asst(22, 'm2', [{ type: 'text', text: '第①段完成,停下等指挥官' }]),
      userText(82, '第①段已合入并落库,开始第②段', { isMeta: true, origin: { kind: 'coordinator' } }), // 等待 60 分钟
      asst(83, 'm3', [toolUse('t2')]),
      toolResult(84, 't2'),
      asst(85, 'm4', [{ type: 'text', text: '在等后台命令' }]),
      userText(95, '后台命令完成', { isMeta: true, origin: { kind: 'task-notification' } }), // 后台命令在跑:干活
      asst(96, 'm5', [{ type: 'text', text: '接着做' }]),
      userText(100, 'This session is being continued from a previous conversation', { isCompactSummary: true }), // 压缩:干活
      asst(101, 'm6', [{ type: 'text', text: '全部完成' }]),
    ]);
    const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT]);
    assert.equal(r.status, 0, r.stderr);
    const [row] = parseCsvStdout(r.stdout);
    assert.equal(row.wall_min, '101.0');
    assert.equal(row.idle_min, '60.0', '只有「停下 → 指挥官消息」那 60 分钟算等待');
    assert.equal(row.active_min, '41.0', 'active_min = wall_min − idle_min');
    assert.equal(row.followups, '1', '追加指令只数指挥官那一条;压缩摘要、后台完成通知与等待共用同一份「外来」判定,不算');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
  }
});

test('续跑等待拆分:停下时还有未完成的工具调用(被打断)不算等待', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-interrupt-'));
  try {
    writeEventsFixture(recordsDir, 'interrupt01', [
      userText(0, '开始'),
      asst(1, 'm1', [toolUse('t1')]),
      userText(30, '[Request interrupted by user]'),
      asst(31, 'm2', [{ type: 'text', text: '好' }]),
    ]);
    const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT]);
    assert.equal(r.status, 0, r.stderr);
    const [row] = parseCsvStdout(r.stdout);
    assert.equal(row.idle_min, '0.0');
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
  }
});

test('--collect --out-dir 遇到旧表头的台账 → 非 0 退出,不许把新列结构追加进旧表', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-oldhdr-'));
  const outDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-oldhdr-out-'));
  try {
    writeGoodFixture(recordsDir, 'oldheader01');
    writeFileSync(path.join(outDir, '2026-01.csv'), 'agent_id,start,tier,wall_min\nx,2026-01-01 00:00,T1,1.0\n');
    const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', EMPTY_CARDS_ROOT, '--out-dir', outDir]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /前置断言失败.*表头/);
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

// 真实数据:2026-09-25 PO 复盘点名的几张卡。只读本机会话记录;记录被滚动清理(约 25–30 天)后
// 对应那张卡的断言跳过而不是红 —— 它验证的是「记录在时算得对」。
// 等待的参照值是讨论会话按「空档大于 10 分钟」估的,本脚本按停下 → 外来消息的定义算,允许差 5 分钟以内。
const REAL_AGENTS = {
  tw10: 'a99f71dbdcf3e5cd7', t4redo: 'a528ce662a72ca1d2', t33: 'a8f568aa29fa4c554',
  t5: 'a5e0a01ca71490470', t3: 'aadcb545d54fdd5ef', tw9: 'a08d786e7d6b0e9ad',
};
test('真实数据:TW10 与 T4 差错台页面(重派)是 T3 档(后者取自任务卡);续跑卡的等待与参照值相差不超过 5 分钟', {
  skip: skipIfMissing(Object.values(REAL_AGENTS)),
}, () => {
  const r = run(['--collect', '--since', '2026-09-21']);
  assert.equal(r.status, 0, r.stderr);
  const byId = new Map(parseCsvStdout(r.stdout).map((x) => [x.agent_id, x]));
  const get = (k: keyof typeof REAL_AGENTS) => {
    const row = byId.get(REAL_AGENTS[k]);
    assert.ok(row, `没找到 ${k} 的行`);
    return row!;
  };
  assert.equal(get('tw10').tier, 'T3');
  assert.equal(get('t4redo').tier, 'T3', 'T4 重派的提示词只写了「C 档要求」,T3 档写在任务卡里');
  assert.equal(get('t4redo').tier_source, 'card');
  const near = (k: keyof typeof REAL_AGENTS, want: number) => {
    const got = Number(get(k).idle_min);
    assert.ok(Math.abs(got - want) <= 5, `${k} 的 idle_min 应约 ${want},实际 ${got}`);
    const row = get(k);
    assert.equal(Math.round((Number(row.wall_min) - Number(row.idle_min)) * 10), Math.round(Number(row.active_min) * 10), `${k}:active = wall − idle`);
  };
  near('t33', 568);
  near('t5', 149);
  near('t3', 46);
  assert.ok(Math.abs(Number(get('t33').active_min) - 55) <= 5, `T33 干活应约 55 分,实际 ${get('t33').active_min}`);
  assert.equal(get('tw9').idle_min, '0.0', 'TW9 没有续跑停顿,等待应为 0');
});

test('真实记录逐条判断:目录在、个别记录缺 → 报出缺的那条(不能只看目录在不在)', () => {
  const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-partial-'));
  try {
    writeGoodFixture(recordsDir, 'present01');
    assert.deepEqual(missingRecords(recordsDir, ['present01', 'purged01']), ['purged01']);
    assert.deepEqual(missingRecords(recordsDir, ['present01']), []);
    assert.deepEqual(missingRecords(path.join(recordsDir, 'no-such-dir'), ['present01']), ['present01']);
  } finally {
    rmSync(recordsDir, { recursive: true, force: true });
  }
});

test('带修饰的档位写法:「档位预判 **T2**」「流程档 **A**」等认得出,列举与行文里的不误认', () => {
  const cases: [string, string, string][] = [
    ['档位预判 **T2**(改渲染逻辑)', 'T2', 'card'],
    ['> 流程档 **A**(单文件逻辑)', 'A', 'card'],
    ['· 验证档 **T3**(新增 schema)', 'T3', 'card'],
    ['> **档位:T1**(只读)', 'T1', 'card'],
    ['回报第一句声明档位(B)与理由', 'B', 'card'],
    ['派单模式:自动。档位 **C**(资金)', 'C', 'card'],
    ['流程档 **C**,验证档 **T3**', 'T3', 'card'], // T 档优先于 A/B/C 档
    ['按 CLAUDE.md 流程分档 A/B/C 表里的规矩', '-', '-'],
    ['各卡的范围、依赖、验证档 T2/T3 由指挥官定', '-', '-'],
  ];
  cases.forEach(([cardText, tier, source], i) => {
    const recordsDir = mkdtempSync(path.join(tmpdir(), 'agentMetrics-mod-'));
    const cardsRoot = mkdtempSync(path.join(tmpdir(), 'agentMetrics-modroot-'));
    try {
      const rel = `docs/campaigns/2026-01-01-测试战役/task-0${i + 1}-写法.md`;
      mkdirSync(path.dirname(path.join(cardsRoot, rel)), { recursive: true });
      writeFileSync(path.join(cardsRoot, rel), `# 卡\n\n${cardText}\n`);
      writeEventsFixture(recordsDir, `mod0${i + 1}`, [
        userText(0, `读任务卡 ${rel} 照做`),
        asst(1, 'm1', [toolUse('t1')]),
        toolResult(2, 't1'),
      ]);
      const r = run(['--collect', '--records-dir', recordsDir, '--cards-root', cardsRoot]);
      assert.equal(r.status, 0, r.stderr);
      const [row] = parseCsvStdout(r.stdout);
      assert.equal(row.tier, tier, `「${cardText}」应取 ${tier}`);
      assert.equal(row.tier_source, source, `「${cardText}」来源应为 ${source}`);
    } finally {
      rmSync(recordsDir, { recursive: true, force: true });
      rmSync(cardsRoot, { recursive: true, force: true });
    }
  });
});
