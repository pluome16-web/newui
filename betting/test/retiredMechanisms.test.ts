import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repoFiles } from './scanFiles';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { RETIRED_MECHANISMS, RETIREMENT_MARKERS, ABSENCE_ASSERTION_MARKERS, isAlias, allRetiredNames, retirementOf } from '../src/lib/retiredMechanisms';

const ROOT = join(__dirname, '..');

// 「已决定不做的机制,名字不许以待办/配置形态活在仓库里」。
//
// 这条守卫的对象不是某个功能,是**我自己的一个系统性盲区**:
// 「删机制要 grep 它在文案里的名字」这条纪律执行了很多次,而 grep 的范围一直是
// 「我想得起来的文件」。2026-08-03 盘点实测,连着漏了同一批文件 ——
// `.env.example` / `docker-compose.yml` / `roadmap.md` 从来没进过检索面。
//
// 所以这里**扫全部被 git 跟踪的文件**,而不是某几个目录:范围不再由记忆决定。

/** 被 git 跟踪的全部文件。用 git 而不是 rglob:未跟踪的产物/本地文件不该进扫描面。 */
function trackedFiles(): string[] {
  // 走共享扫描面:已跟踪 ∪ 未跟踪未忽略,**并剔掉已删的**(裸 git ls-files 会列出
  // 工作区已删的文件,读它必 ENOENT —— 守卫红在无关原因上,2026-08-08 实撞)。
  return repoFiles(/./);
}

/**
 * 历史档案:允许原样保留退役机制的名字,**不要求逐行带退役标记**。
 *
 * 判据不是「这份文件比较麻烦」,而是**它记录的是过去某一时刻的事实**:
 * 变更日志与 ADR 就该保留当时的原文,快照式盘点报告顶部自己写明了「按快照读」,
 * PRD 定稿即冻结(项目既有约定)。改写它们等于篡改记录。
 */
const ARCHIVES = [
  'docs/CHANGELOG.md',
  'docs/decisions.md',
  'src/lib/retiredMechanisms.ts',   // 登记表本身:这些名字就是它的内容
  'test/retiredMechanisms.test.ts', // 本文件(扫全仓的守卫要排除自己 —— 纪律 ②ʸ)
  // **写这条守卫的规则文档**。它必须原样举出「一行 `KYC_PROVIDER: stub` 会被人 cp 走照着配」
  // 这样的例句才说得清判据 —— 而那正是本守卫要抓的形状。这是纪律 ②ʸ 的第 8 次实测:
  // 「守卫要排除自己」里的「自己」不只是测试文件,**还包括解释它为什么存在的那份文档**。
  '.claude/rules/change-discipline.md',
];
// docs/reviews/:关卡验收报告,定稿即冻结(2026-09-01,见 docs/review-protocol.md)。
// 报告会原样引用当时的机制名,而它是那一刻的证据、不回改 —— 同 docs/archive/ 的理由。
// docs/inventory/audit-*:模块盘点快照,定稿即冻结(2026-09-01);常驻页 product-status.html 不在此前缀内,仍扫。
// docs/releases/:发布说明,**与 CHANGELOG 同性质** —— 一份 `<日期>-<提交>.md` 记的是那一次发布当时的
// 事实,由生成器产出后不回改。它必然会原样写出当时还活着、后来被退役的机制名(2026-09-04 实撞:
// 「PP 电子」这个展示名进不了退役登记表,就是被 `docs/releases/2026-08-16-1f2150f.md` 挡着)。
// 判据同 ARCHIVES 那段:改写记录等于篡改记录。
// docs/campaigns/<已收口战役>/:战役收口后目录只作历史留存(先例:964a4a6 归档提交原话),
// plan 与派单必然原样写着当时还活着、后来被退役的机制名(2026-09-08 实撞:PP 电子退役后,
// 供应商接入面战役自己的 45 处历史记录反被登记表打红)。**只豁免已收口的,活战役必须继续扫** ——
// 活 plan 把退役机制当现行指引写,正是本守卫要抓的形状。收口一条补一行。
const CLOSED_CAMPAIGNS = [
  'docs/campaigns/2026-09-02-对账优化/',
  'docs/campaigns/2026-09-02-法币充值支付/',
  'docs/campaigns/2026-09-03-供应商接入面/',
  'docs/campaigns/2026-09-04-增长与忠诚修复/',
  'docs/campaigns/2026-09-04-资金补验/',
  'docs/campaigns/2026-09-07-返水按场馆定价/',
];
// docs/changelog/:`docs/CHANGELOG.md` 按体积切出的分片(2026-09-13,战役「开发速度优化」T05)——
// 就是原来那份整文件里的历史条目,只是换了存放位置,理由与 ARCHIVES 里的 CHANGELOG 那一行相同。
// `docs/CHANGELOG.md` 本身仍留在 ARCHIVES:它现在是索引 + 新条目收件区,新条目同样是记录。
const ARCHIVE_PREFIXES = ['docs/prd/', 'docs/inventory-', 'docs/archive/', 'docs/reviews/', 'docs/inventory/audit-', 'docs/releases/', 'docs/changelog/', ...CLOSED_CAMPAIGNS];

function isArchive(path: string): boolean {
  return ARCHIVES.includes(path) || ARCHIVE_PREFIXES.some((p) => path.startsWith(p));
}

/**
 * **命令输出的物证快照**(战役采证 `.log`)。2026-09-12 汇流加。
 *
 * 判据与 `docs/releases/` 同一条:它记录的是**过去某一时刻某条命令打印了什么**,
 * 由机器产出、不回改 —— 改一个字它就不再是物证。它也不可能构成本守卫要抓的形状
 * (「把退役机制当现行指引写」):一份 `npm test` 的 stdout 里出现某个名字,
 * 说的只是当时那条测试还在跑,不是在教谁照着配。
 *
 * **为什么不靠 `CLOSED_CAMPAIGNS`**:那张表按「战役收没收口」豁免,而物证与收口无关 ——
 * 一个还在跑的战役,它昨天采的 `npm test` 日志同样是不可改的历史。实撞:远端那条线把
 * `tplKeyOf` 登记成退役名字,而本地这条线在途战役的四份测试日志里有它,两边各自都对。
 *
 * 粒度刻意只到 `.log`:同目录下的 `.md`(人写的分析、结论)照扫 —— 那才是会误导人的那半。
 * 下面那条测试断言「被豁免的 .log 必须全在 docs/campaigns/ 下」,免得这条将来悄悄变宽。
 */
function isEvidenceLog(path: string): boolean {
  return path.startsWith('docs/campaigns/') && path.endsWith('.log');
}

/** 二进制/生成物:扫了没意义,且会产生乱码噪音。 */
const SKIP_EXT = /\.(png|jpg|jpeg|gif|svg|ico|woff2?|ttf|xlsx|pdf|lock)$/i;

/** 这一行是注释/引用(而不是会被执行、会被 cp 走的代码或配置)。 */
function isProse(line: string): boolean {
  return /^\s*(\/\/|\/\*|\*|#|>|\|)/.test(line);
}

/**
 * 判定某一行能否豁免。
 *
 * **代码行严格同行,散文按块** —— 两种判据不同,理由也不同:
 *  · 一行 `KYC_PROVIDER: stub` 会被人 `cp` 走照着配,它必须自己带上退役说明,
 *    否则读的人根本不会往上翻。
 *  · 一段解释历史的注释块拆成 5 行,要求每行都写「已退役」只会让人不写注释。
 *    块里有一句说清就够 —— 读的人是连着读的。
 * 这条区分是 2026-08-03 实测出来的:先按「一律同行」写,结果我自己补的三段
 * 历史说明全部落在相邻行,守卫照红 —— 说明规则对散文过严。
 */
function exempt(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (RETIREMENT_MARKERS.some((m) => line.includes(m))) return true;
  // 断言「它不许回来」的守卫必须原样写出这个名字 —— 那是最该留着的一类出现。
  if (ABSENCE_ASSERTION_MARKERS.some((m) => line.includes(m))) return true;
  // 同音词:这四个字指的是另一件仍然生效的事(见登记表 aliases)。
  if (isAlias(line)) return true;
  if (!isProse(line)) return false;   // 代码/配置行到此为止:必须同行
  // 散文:向上下各扫同一段连续的注释块
  for (let i = idx; i >= 0 && isProse(lines[i]); i--) {
    if (RETIREMENT_MARKERS.some((m) => lines[i].includes(m))) return true;
  }
  for (let i = idx; i < lines.length && isProse(lines[i]); i++) {
    if (RETIREMENT_MARKERS.some((m) => lines[i].includes(m))) return true;
  }
  return false;
}

test('**已决定不做的机制,名字不许以活形态出现在任何被跟踪的文件里**', () => {
  const names = allRetiredNames();
  assert.ok(names.length >= 8, `登记表只有 ${names.length} 个名字 —— 守卫多半在空转`);

  const files = trackedFiles().filter((f) => !SKIP_EXT.test(f) && !isArchive(f) && !isEvidenceLog(f));
  // **前置断言**:扫不到目标必须红,而不是「零违规」式通过(守卫空转是本项目老陷阱)。
  assert.ok(files.length >= 500, `只扫到 ${files.length} 个文件 —— git ls-files 多半没跑通`);
  // 已知实例:2026-09-11 T09 把三条单独的死名守卫并进本表时,**它们的前置断言一个不丢地搬过来** ——
  //  · 客服联系方式三名(原 preLaunchFixes2,T08 · S-13):ts / tsx / mjs 三个分支各一个;
  //  · `DateRangeFilter`(原 adminQueryFilter ⑤,T02):后台筛选组件与它的口径纯层;
  //  · 三个旧页名(原 wagerVenueSpec):那一批的代表性新文件。
  // 只断数量的话,豁免前缀写宽一截、或某一类扩展名从 git 那条路上掉了,数量仍然过线(纪律 ②ᶻ″)。
  for (const known of ['src/lib/tenant.ts', 'src/app/admin/users/UsersManager.tsx', 'scripts/release-notes.mjs',
    'src/components/admin/AdminQueryFilter.tsx', 'src/lib/adminQuerySpec.ts', 'src/lib/wagerVenueSpec.ts']) {
    assert.ok(files.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧(git 那条路没跑通,或豁免前缀写宽了)`);
  }

  const bad: string[] = [];
  for (const f of files) {
    let text: string;
    try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
    // 快速跳过:绝大多数文件一个名字都不含
    if (!names.some((n) => text.includes(n))) continue;

    const lines = text.split('\n');
    for (const [i, line] of lines.entries()) {
      const hit = names.find((n) => line.includes(n));
      if (!hit) continue;
      // **豁免的是这一行,不是这个文件** —— 同一份文件里,一句解释退役的注释可以留,
      // 而一个真的还在读它的赋值语句照样会红。
      if (exempt(lines, i)) continue;
      const r = retirementOf(hit);
      bad.push(`${f}:${i + 1}  「${hit}」(${r?.label} — ${r?.decision})\n      ${line.trim().slice(0, 110)}`);
    }
  }

  assert.deepEqual(bad, [],
    '这些地方还留着已决定不做的机制,且没有说明它已经没了 ——\n'
    + '新人照着配 / 照着排期就会被误导。要么删掉,要么在**同一行**写清它已退役:\n\n'
    + bad.join('\n') + '\n');
});

test('登记表本身可用:每条都有拍板依据,名字不重复', () => {
  for (const m of RETIRED_MECHANISMS) {
    assert.ok(m.decision.trim().length > 6, `${m.label} 缺拍板依据 —— 报错时别人无法判断是不是误报`);
    assert.ok(m.names.length > 0, `${m.label} 一个名字都没登记`);
  }
  const all = allRetiredNames();
  assert.equal(new Set(all).size, all.length, `登记表里有重名:${all.join(', ')}`);
});

// ⚠️ **原来的判定在「仓库里没有被跟踪的 .log」的仓库里是错的,别改回去**(2026-12-19 T00c,L-215 同批)。
// 原来:扫仓库里实际存在的 `.log`,前置断言「≥ 50 个」,再断它们都在 docs/campaigns/ 下。
// 那 50 个是原开发机上用 `git add -f` 强行跟踪的采证日志;`*.log` 本被 `.gitignore` 忽略,
// 仓库导入新机器时一个都没带过来 —— 于是本仓库里前置断言恒红(「只扫到 0 个」),
// 而它要守的那句话(豁免判定只放过 docs/campaigns/ 下的 .log)根本没被检查到。
// 换句话说,原判定守的对象是**判定函数**,却借道「仓库里恰好有一批 .log」来量它:量具不在,守卫就瞎。
// 现在:直接对判定函数 `isEvidenceLog` **喂构造的路径、两个方向断**,不依赖仓库里有没有 .log ——
// 判定一旦放宽(比如只看 `.endsWith('.log')`),下面「不许放过」那一组当场红并点名路径。
// 为什么不更弱:原来能抓到的「判定变宽」这里全都抓得到(而且不再依赖量具);仓库里实际存在的 .log
// 那条扫描**原样保留**为附加断言(有就必须都在 docs/campaigns/ 下),只去掉了「至少 50 个」这条量具前提。
test('物证豁免不许变宽 —— 被它放过的 `.log` 必须全在 docs/campaigns/ 下', () => {
  const mustPass = [
    'docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test.log',
    'docs/campaigns/x/verify/x.log',
  ];
  const mustNotPass = [
    'src/x.log',                                   // 代码目录
    'docs/x.log',                                  // docs/ 但不在战役目录
    'docs/reviews/evidence-x/npm-test.log',        // 另一处物证目录(那里的规矩是 .txt 白名单,不归本豁免)
    'test/docs/campaigns/x.log',                   // 前缀不在开头
    'docs/campaigns/x/verify/README.md',           // 战役目录里的人写文档照扫(粒度只到 .log)
    'docs/campaigns/x/verify/x.log.md',
    'docs/campaignsx/x.log',                       // 目录名只差一截
  ];
  for (const p of mustPass) assert.equal(isEvidenceLog(p), true, `战役物证日志 ${p} 没被豁免 —— 判定写窄了`);
  for (const p of mustNotPass) {
    assert.equal(isEvidenceLog(p), false, `${p} 不在 docs/campaigns/ 下(或不是 .log),却会被当成物证放过 —— 物证豁免变宽了,收窄 isEvidenceLog`);
  }
  // 附加:仓库里实际存在的 .log(原开发机上被强制跟踪的那批;本仓库可以一个都没有)也必须都在战役目录下。
  const logs = trackedFiles().filter((f) => f.endsWith('.log'));
  const outside = logs.filter((f) => !isEvidenceLog(f));
  assert.deepEqual(outside, [],
    `这些 .log 不在战役物证目录下,却会被当成物证放过:${outside.join(', ')} —— 要么挪进 docs/campaigns/,要么收窄这条豁免`);
});

test('退役标记不许太宽 —— 否则一句普通注释就能豁免', () => {
  // 这条防的是「把标记表塞成什么都算」从而让守卫恒绿。
  // 判据:标记必须是**在说这东西没了**,不能是随处可见的常用词。
  for (const m of RETIREMENT_MARKERS) {
    assert.ok(m.length >= 1, '空标记会匹配一切');
  }
  // 抽一句典型的「还在用」的写法,确认它拿不到豁免
  const stillUsing = "  KYC_PROVIDER: stub";
  assert.ok(!RETIREMENT_MARKERS.some((mk) => stillUsing.includes(mk)),
    '一句纯配置行拿到了豁免 —— 标记表太宽,守卫会恒绿');
});

// ── 豁免表不许有死条目(2026-09-01,与 docFacts 侧同一条判据,各钉各的表 —— 纪律 ②⁷)──
test('本守卫的 ARCHIVES 每个路径都必须真实存在 —— 死豁免要自己响', () => {
  assert.ok(ARCHIVES.length >= 4, `ARCHIVES 只有 ${ARCHIVES.length} 条,列表可能被搬走了`);
  const dead = ARCHIVES.filter((f) => !existsSync(join(ROOT, f)));
  assert.deepEqual(dead, [],
    `豁免表指着不存在的文件:${dead.join(', ')} —— 文件挪走/删除时要同步清这条豁免`);
});

