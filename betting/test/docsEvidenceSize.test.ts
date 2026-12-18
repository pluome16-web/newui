import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

/**
 * `docs/` 单文件体积棘轮(2026-09-11,战役「开发速度优化」T07 · 裁决 D-146 / D-147)。
 *
 * ── 防什么形态 ────────────────────────────────────────────────────────────
 * 把测试 / 命令的**原始输出整份**提交进 `docs/` 当物证。冻结时 `docs/` 下超过 300 KiB 的
 * 11 个文件里,除 `CHANGELOG.md` 外 10 个全是这一种(单份 484–990 KiB),每轮关卡验收添一份。
 * 每次 grep / 读文件 / 文档校验都要穿过它们;而进了 git 历史的体积**再也缩不回去**
 * (从工作树删掉,`.git` 里仍在)。
 * 规矩本身写在 `docs/review-protocol.md` §10「物证怎么留」:原文存成 `.log`(被 `.gitignore`
 * 忽略)、只提交摘要。**这条守卫是那条规矩的机器半边。**
 *
 * ── 为什么它被允许加(本战役的主线恰好是「守卫只有加没有减」)──────────────────
 * 它是**体积判据,不是措辞判据**:不读任何一句话,只看字节数 —— 改文案、改代码、改规矩
 * 都不会让它红。唯一会自然撞线的是某份正常文档自己长大了,那时的答案是**拆那份文档**,
 * 不是登记(白名单只许减)。
 *
 * ── 什么条件下可退休(按 `CLAUDE.md`「守卫退休条款」的两条判据,不另立)──────────
 * ① 它断的对象不存在了:`docs/` 不再是仓库里的文档目录(整体迁出 / 改名)。
 *    改名时要做的是把扫描面跟过去,不是删守卫 —— 形态还在,只是换了目录。
 * ② 同一形态有了更上游的机器判据:例如 Gitea 仓库 / pre-receive 钩子在**推送层**拒收
 *    `docs/` 下超过 300 KiB 的文件。那一层拦在所有入口之前,本守卫就成了重复判据。
 * 以下都**不是**退休理由:「很久没红过」(安静正是它在起作用);「白名单清空了」——
 * 清空之后它照样拦新的,那才是它的正业。
 *
 * ── 阈值怎么来的 ──────────────────────────────────────────────────────────
 * 冻结时(`3fb3145e`)`docs/` 下不在名单里的最大文件是 `docs/flows.md`,143,587 字节(约 140 KiB);
 * 300 KiB 约是它的 2.1 倍 —— 正常文档要翻一倍多才会撞线,而最小的一份原始输出(484 KiB)
 * 仍在线外很远。单位是 KiB,与 `find docs -type f -size +300k` 同口径(严格大于 307200 字节)。
 *
 * ── 扫描面 ────────────────────────────────────────────────────────────────
 * `repoFiles`:已跟踪 ∪ 未跟踪但未被忽略,含义正好是「已经或将要进 git 的」——
 * · 被 `.gitignore` 忽略的本机原文(`*.log`)**不扫**:那正是规矩要求的落点;
 * · 未跟踪的新文件**要扫**:在它被提交**之前**红,而不是进了历史才红。
 * 接受的代价:共享工作树里谁往 `docs/` 写了一份未忽略的大文件(比如 `npm test > …/npm-test.txt`),
 * 所有会话的全量测试都会红在它上面 —— 连正在往里写的那一轮自己也可能红 —— 直到它改名成 `.log`。
 * 报错会点名文件与体积,修法就是改名。
 */

const ROOT = new URL('..', import.meta.url).pathname;

/** 300 KiB。严格大于才算超标,与 `find -size +300k` 一致。 */
const LIMIT_BYTES = 300 * 1024;

const kib = (bytes: number) => `${Math.round(bytes / 1024)} KiB`;
const sizeOf = (p: string) => statSync(join(ROOT, p)).size;

/**
 * 冻结快照 —— `3fb3145e`(2026-09-11)当场 `find docs -type f -size +300k` 的全集,值是当时的字节数。
 * **永不增加、永不修改。** 它是棘轮的基线:在册名单只能是它的子集。
 * 往这里加一行 = 改判定让它绿,按 `.claude/rules/change-discipline.md` ②ᵈ 处理(三不许)。
 */
const FROZEN_AT = '3fb3145e';
const FROZEN_COUNT = 11;
const FROZEN: Readonly<Record<string, number>> = {
  'docs/CHANGELOG.md': 1_914_252,
  'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test.log': 1_013_753,
  'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test-master基线-dc57633.log': 1_011_222,
  'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/npm-test-T08.log': 1_002_955,
  'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/npm-test-master基线-8bde663.log': 1_000_500,
  'docs/reviews/evidence-2026-09-10-按形态扫全仓/npm-test.txt': 957_432,
  'docs/reviews/evidence-2026-09-05-法币余项-t02/npm-test.txt': 638_577,
  'docs/reviews/evidence-2026-09-04-归集/unit-tests.txt': 565_429,
  'docs/reviews/evidence-2026-09-04-资金补验/npm-test-snap.txt': 524_808,
  'docs/reviews/evidence-2026-09-01-隔离与权限/npm-test-snap.txt': 503_657,
  'docs/reviews/evidence-2026-09-01-资金板块/npm-test-snap.txt': 495_997,
};

/** 冻结物证的共同在册理由:冻结报告按路径引用着它们,挪走 = 打断验收条款的取处。 */
const D146 = 'D-146 冻结物证(测试原始输出),不搬不删不改';

/**
 * 当前在册 —— **只许删,不许加**(断言「棘轮」)。每条写清为什么在册。
 * 什么时候删:断言「自清洁」会红着告诉你(文件没了,或掉到 300 KiB 以下)。
 */
const ALLOWLIST: readonly { path: string; why: string }[] = [
  {
    path: 'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test.log',
    why: `${D146};注单编号战役 T08 合入验证,\`.log\` 本被忽略、当时用 git add -f 强行加入`,
  },
  {
    path: 'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test-master基线-dc57633.log',
    why: `${D146};注单编号战役 T08 合入验证的 master 基线,同上 -f 加入`,
  },
  {
    path: 'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/npm-test-T08.log',
    why: `${D146};注单编号战役 T08 自验,同上 -f 加入`,
  },
  {
    path: 'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/npm-test-master基线-8bde663.log',
    why: `${D146};注单编号战役 T08 自验的 master 基线,同上 -f 加入`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-10-按形态扫全仓/npm-test.txt',
    why: `${D146};引用方 REVIEW-按形态扫全仓-2026-09-10 · INPUT-2026-09-09-按形态扫全仓 · reviews/README`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-05-法币余项-t02/npm-test.txt',
    why: `${D146};引用方 campaigns/2026-09-05-法币余项/plan.md`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-04-归集/unit-tests.txt',
    why: `${D146};引用方 REVIEW-归集-2026-09-04-r2`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-04-资金补验/npm-test-snap.txt',
    why: `${D146};引用方 inventory/audit-2026-09-02-资金第二轮 · 资金补验战役 plan / task-02 / task-03`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-01-隔离与权限/npm-test-snap.txt',
    why: `${D146};引用方 INPUT-2026-09-01-隔离与权限`,
  },
  {
    path: 'docs/reviews/evidence-2026-09-01-资金板块/npm-test-snap.txt',
    why: `${D146};引用方 INPUT-2026-09-01-资金板块 · reviews/README`,
  },
];

const docs = repoFiles(/^docs\//);
const listed = new Set(ALLOWLIST.map((e) => e.path));

const FIX_HINT =
  '它若是物证:原文改存成 `.log`(被 .gitignore 忽略)、只提交摘要 —— 见 docs/review-protocol.md §10;' +
  '若是正常文档长大了:拆它。**不许加进白名单**(只许减不许增)。';

test('前置:冻结快照完整,扫描面没塌', () => {
  assert.equal(
    Object.keys(FROZEN).length,
    FROZEN_COUNT,
    `冻结快照必须恰好 ${FROZEN_COUNT} 条(${FROZEN_AT} 当场实测)—— 往里加一条就是在改判定让它绿`,
  );
  assert.equal(listed.size, ALLOWLIST.length, '在册名单里有重复项');
  for (const e of ALLOWLIST) assert.ok(e.why.trim().length >= 8, `${e.path} 没写在册理由`);
  assert.ok(docs.length >= 300, `docs/ 扫描面只有 ${docs.length} 个文件 —— 扫描面塌了,下面的断言会空转`);
  assert.ok(docs.includes('docs/flows.md'), '扫描面里没有 docs/flows.md —— 扫描面塌了');
  assert.ok(
    docs.some((f) => /[^\x00-\x7f]/.test(f)),
    '扫描面里一个中文路径都没有 —— 冻结物证全在中文目录下,`git ls-files -z` 若失效它们会被静静滤掉',
  );
});

test('棘轮:在册名单只许减不许增', () => {
  const added = ALLOWLIST.map((e) => e.path).filter((p) => !(p in FROZEN));
  assert.equal(
    added.length,
    0,
    `白名单只许减不许增 —— 下面这些不在 ${FROZEN_AT} 的冻结快照里:\n  ${added.join('\n  ')}\n${FIX_HINT}`,
  );
});

test('主判据:docs/ 下不许出现白名单以外、超过 300 KiB 的文件', () => {
  const over = docs
    .filter((f) => !listed.has(f))
    .map((f) => ({ f, size: sizeOf(f) }))
    .filter((x) => x.size > LIMIT_BYTES);
  assert.equal(
    over.length,
    0,
    `docs/ 下有文件超过 300 KiB:\n  ${over.map((x) => `${x.f}(${kib(x.size)},${x.size} 字节)`).join('\n  ')}\n${FIX_HINT}`,
  );
});

test('自清洁:在册的每一条都必须仍然超标,否则删掉它', () => {
  for (const { path } of ALLOWLIST) {
    assert.ok(docs.includes(path), `白名单里的 ${path} 已不在 docs/ 扫描面里(删了 / 挪了 / 被忽略了)—— 删掉这一条`);
    const size = sizeOf(path);
    assert.ok(
      size > LIMIT_BYTES,
      `白名单里的 ${path} 已掉到 ${kib(size)}(≤ 300 KiB)—— 删掉这一条。` +
        '留着它,这个文件以后再长回去就不会有任何信号',
    );
  }
});
