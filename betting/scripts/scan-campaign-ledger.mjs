#!/usr/bin/env node
/**
 * 扫描器 · 战役台账编号(裁决 `D-NN` / 教训 `L-NN`)重号
 *
 * 战役 `docs/campaigns/2026-09-07-按形态扫全仓/` T10,来源教训 **L-36**。
 * 守卫在 `test/campaignLedger.test.ts`(它 import 本文件,**判定只有这一份实现**)。
 *
 * ── 为什么要它 ────────────────────────────────────────────────────────
 * 台账是「裁过的事不许在别的会话里被重新发明」的唯一载体:别处(派单、
 * 分诊清单、提交说明)靠**编号**引用一条裁定。两条 `D-61` 意味着别处写
 * 「按 D-61 执行」时,执行的人不知道是哪一条 —— 而台账的全部价值就在
 * 「裁过的事不用再裁一遍」。
 *
 * 编号在本战役内撞过三次。第一次之后的归宿写成了**一条纪律**
 * (「裁决号由指挥官独占分配」),它没挡住,第二次照撞。
 * 指挥官协议 §6 第三档:同一形态第二次出现 → 升级成机器判据,不许再写纪律。
 *
 * ── 判定单位是「一个标题节」,不是「一张表」也不是「一个文件」──────────
 * 同一个编号在一份 plan.md 里**本来就会出现在多处**:主台账一条、
 * 「复盘·逐条核归宿」一条、「待办与去向」一条 —— 那是同一条裁定的三个视图,
 * 不是重号(实测 `2026-09-05-游戏接入生产就绪` 的 L-17…L-25 各出现 2–3 次,全合法)。
 * 所以不能按文件判。
 *
 * 也**不能按物理表判**:主台账经常被中间的说明段落劈成多张表 ——
 * `2026-09-03-供应商接入面` 的裁决台账 D-01…D-28 是 **8 张**物理表,
 * 本战役自己的教训台账 L-32…L-37 是 **2 张**(L-35 与 L-37 之间有一个空行)。
 * 按物理表判的话,**L-36 那次撞号所在的那张台账正好是被劈开的**,守卫看不见。
 * 写这个扫描器时先按物理表实现过一版,是拿真实 9 份 plan 跑出来才发现的。
 *
 * 所以判定单位 = **最近一个 markdown 标题(任意级别)以下的全部表格行**。
 * 实测:9 份 plan 归出 12 个节,零误报(每个「归宿表 / 待办表」都自带标题)。
 *
 * **接受的边界(明写,别当它是全覆盖)**:若有人把主台账与归宿表塞进同一个标题下,
 * 会误报;若一份 plan 通篇没有标题,整份文件算一个节。当前 9 份都不是这样。
 *
 * ── 什么算「占用一个编号」──────────────────────────────────────────
 * **只认表格行第一格的开头**(`| **D-60** | …` 或 `| L-33 | …`)。
 * 正文里提到编号(「上一轮我把 L-35 写成…」)、或第一格中段提到的,
 * **都不算占用** —— 算了就会误报,而误报的代价是这条守卫从此没人看。
 *
 * ── 第二维:跨战役也要全局唯一(T12,裁决 D-69)────────────────────────
 * **勘误(2026-09-07,T12)**:本文件头原写「跨战役编号不管…要不要全局唯一是
 * 流程决定,得 PO 定」。PO 已定:**要全局唯一**(D-69)。所以现在是两维 ——
 * 节内唯一(T10)与跨战役唯一(T12),两维各自会红,别把其中一维弄哑。
 *
 * 理由就是 T10 已经写过的那条,只是范围更大:别处写「按 D-26 执行」时,
 * **不带战役名就指不到唯一一条** —— 而实测 D-26 真的同时被两条链占着。
 *
 * **分配机制:不建中心分配器。** 下一个可用号 = 全仓已用最大号 + 1
 * (`nextAvailableId`),扫描器自己就是分配依据 —— 不需要号段管理员,
 * 也不需要一张「已分配」表(那张表自己会漂)。
 * ⚠️ **每新增一条台账行时当场重新取**,不许开战役时取一次然后按号段往下写:
 * 取一次只在那一瞬间正确 —— 本战役开号时取到 L-31 声明「从 L-32 起」,
 * 而返水战役那条链还在往下长,也长到了 L-32…L-35,当场撞了 4 个号。
 * 两个会话同时取到同一个值仍会撞,那由这道守卫在提交时兜底(跟 git 冲突
 * 同样的处理方式),不为它造协调设施。
 *
 * ── 存量 32 个重号:画线,不改(裁决 D-70)──────────────────────────
 * 画线之前三条链各自编号,存量 32 个跨战役重号登记进 `CROSS_CAMPAIGN_EXEMPT`
 * **不动**,守卫只管新增。不改的理由:那些编号**已经进了 git 提交说明**
 * (例 `2ed3a2f` 写着「T08 按 D-61 返修」),提交说明改不了;而改别人战役的
 * plan.md 会撞在途文件。代价是那批老号引用时仍要带战役名 —— 有限且已知。
 *
 * **豁免表是棘轮,不是后门**:条目数冻结(`===`,不是 `<=`),涨了就红;
 * 且每个条目都要**仍然扫得到**,否则清理掉一边之后它会变成一张过期的通行证。
 * 两条都在 `test/campaignLedger.test.ts` 里各有断言。
 *
 * ── 取号要扫每个 worktree(裁决 D-118,来源教训 L-71)──────────────────────
 * 上面「全仓最大 + 1」原来只扫**本树**(`scopeFiles`)—— 与守卫同一个扫描面。
 * 撞号就发生在这里:一个指挥官的台账**一直没提交**、只躺在它自己的 worktree 里,
 * 别的指挥官照「全仓最大 + 1」取号时看不到它,取到了同一批号(D-74~D-84 / L-45~L-47,
 * 同一形态第二次出现,第一次是 L-32…L-35)。守卫在提交时才拦得住,而撞号发生在提交之前。
 *
 * 所以取号改用 `--next D` / `--next L`:扫 **`master` 上已提交的** · **主树工作区** ·
 * **`git worktree list` 列出的每个 worktree 工作区**(已跟踪含未提交改动 ∪ 未跟踪未忽略),
 * 判定是纯函数 `nextIdFromSources`,口径与守卫同一套(只认 `SCOPE` 内、表格行第一格开头的编号)——
 * 评审文件里那个证伪用的示例号 `D-901`、正文里随手提到的号,都不算。
 * **守卫的扫描面不变**(仍是本树):守卫判的是「这棵树要提交的东西」,取号判的是「别人手里有什么」。
 *
 * 两条口径:
 * - **读不到就拒绝出号**:目录还在却读不了的 worktree / 取不到 `master` → 退出码 1、不印号。
 *   少扫一份就可能取到别人已占的号,正是 L-71;目录已经没了的(prunable)里没东西可读,只提示跳过。
 * - **接受的边界**:某个 worktree 里有人正在做证伪、临时把一个号改大(REVIEW 里真做过 `D-01 → D-901`),
 *   取号会被顶高。方向是「留空号」不是「撞号」,无害;stderr 会印出最大号出自哪一处,顶高了看得出来。
 *
 * ── 仓库形状不再写死(L-213,战役「新玩家前端 /v2 接入」T00)──────────────
 * 原实现按「项目根 = git 仓库根、主分支叫 master」写死。在「git 根在上一层、项目在子目录 `betting/`、
 * 只有 `main`」的仓库里:默认调用**拒绝出号**(`master` 不存在);换个 ref 调用则 `git show <ref>:docs/…`
 * 路径少了前缀,**静默读到 0 份**,出 `D-01` 这种必撞的号;worktree 扫描同理(`git ls-files` 在仓库根跑,
 * 路径带前缀,一份都匹配不上 `SCOPE`)。现在:
 * - 已提交来源的 ref **自动取**(`committedRefOf`):① 本地有 `master` 用它 → ② `origin/HEAD` 指向的默认分支
 *   (本地同名分支优先,否则用远端跟踪分支)→ ③ 本地 `main`;都取不到 → `unreadable`,拒绝出号。
 * - 路径一律补上项目相对仓库根的前缀(`git rev-parse --show-prefix`),已提交来源与各 worktree 同一份前缀。
 * - **已提交来源读到 0 份 plan 也拒绝出号**:扫描面塌了与读不到是同一件事,不许当成「一个号都没有」。
 *
 * 用法:
 *   node scripts/scan-campaign-ledger.mjs          # 摘要 + 逐条重号(两维)
 *   node scripts/scan-campaign-ledger.mjs --json   # 机器可读
 *   node scripts/scan-campaign-ledger.mjs --all    # 连每个编号的出处一起列
 *   node scripts/scan-campaign-ledger.mjs --next D # 取号:下一个裁决号(stdout 只印号,出处印在 stderr)
 *   node scripts/scan-campaign-ledger.mjs --next L # 取号:下一个教训号
 *   node scripts/scan-campaign-ledger.mjs --next   # 两个一起印(扫描面同上)
 *   node scripts/scan-campaign-ledger.mjs --next D --root <项目目录>  # 测试用:对指定项目目录取号
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoShape } from './repo-shape.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 被锁住的扫描面:战役目录下的 plan.md。 */
export const SCOPE = /^docs\/campaigns\/[^/]+\/plan\.md$/;

/** 表格行第一格开头的编号(允许 `**` 粗体与前导空格)。 */
const ID_AT_CELL_START = /^\s*\*{0,2}\s*([DL]-\d+)/;

/**
 * 扫描面 = 已跟踪 ∪ 未跟踪但未被 .gitignore 排除。
 *
 * **不能只用 `git ls-files`** —— 它只列已跟踪文件,而新开的战役目录恰恰是
 * 新增未 add 的,于是守卫对最该扫的那份 plan 一个字都没扫
 * (2026-08-05 实撞,`test/scanFiles.ts` 有全文)。
 */
export function scopeFiles(pattern = SCOPE, cwd = ROOT) {
  // `-z` + `core.quotepath=false` 是必须的:战役目录名是中文,而 `git ls-files`
  // 默认把非 ASCII 路径**转义并加引号**(`"docs/campaigns/2026-09-07-\346\214..."`)——
  // 那种字符串一条都匹配不上 SCOPE,扫描面当场塌成 0 而守卫静静地绿。
  // 写这个扫描器时第一版就是这么塌的,靠「扫到 0 必须红」那条前置断言当场看见。
  const g = (args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args, '-z'], {
    cwd, encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tracked = g(['ls-files']);
  const untracked = g(['ls-files', '--others', '--exclude-standard']);
  return [...new Set(`${tracked}\0${untracked}`.split('\0'))]
    .filter((f) => f && pattern.test(f))
    .filter((f) => existsSync(join(cwd, f)))
    .sort();
}

/**
 * 子进程 git 的环境:去掉 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE`。
 * 在 git hook 里跑时这几个变量是设好的,会盖过 `cwd` —— 扫别的 worktree 时读回的是**本树**,
 * 取号就又回到了只看自己(L-71 的原形),而且不报错。
 */
function gitEnv() {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  return env;
}

/** 一行表格行的第一格(去掉前导 `|`);不是表格行返回 null。 */
export function firstCell(text) {
  const t = String(text ?? '').trimStart();
  if (!t.startsWith('|')) return null;
  const rest = t.slice(1);
  const end = rest.indexOf('|');
  return end === -1 ? rest : rest.slice(0, end);
}

/** 一行占用的编号;不占用(正文、非表格行、编号不在第一格开头)返回 null。 */
export function idOfRow(text) {
  const cell = firstCell(text);
  if (cell === null) return null;
  const m = ID_AT_CELL_START.exec(cell);
  return m ? m[1] : null;
}

/** 摘要:该行去掉编号后的开头一小段,让失败信息一眼看出是哪两条。 */
function gistOf(text) {
  const cell = firstCell(text) ?? '';
  const after = cell.replace(ID_AT_CELL_START, '').replace(/^\s*\*{0,2}\s*/, '').trim();
  const body = after || String(text).split('|')[2]?.trim() || '(无摘要)';
  return body.length > 60 ? `${body.slice(0, 60)}…` : body;
}

/**
 * 扫一份 plan 的内容。**容错**:并行会话可能正在保存,拿到的可能是半截内容 ——
 * 表格残缺 / 编号缺失 / 文件为空,一律只跳过,不许崩。
 */
export function scanSource(file, src) {
  const lines = String(src ?? '').split('\n');
  const occurrences = [];
  const duplicates = [];
  let section = { line: 0, title: '(文件开头 · 无标题)' };
  let seen = new Map(); // 本节内 id -> 第一次出现

  lines.forEach((text, i) => {
    if (text.startsWith('#')) {
      section = { line: i + 1, title: text.replace(/^#+\s*/, '').trim() || '(空标题)' };
      seen = new Map();
      return;
    }
    let id = null;
    try { id = idOfRow(text); } catch { id = null; } // 半截内容不许打断整轮
    if (!id) return;
    const hit = {
      file, id, line: i + 1,
      section: section.line, sectionTitle: section.title,
      gist: gistOf(text),
    };
    occurrences.push(hit);
    const first = seen.get(id);
    if (first) duplicates.push({ ...hit, firstLine: first.line, firstGist: first.gist });
    else seen.set(id, hit);
  });

  return { file, occurrences, duplicates };
}

/** 读一份文件并扫;读不到(权限/竞态删除)只记 skipped,不抛。 */
export function scanFile(file) {
  let src;
  try {
    src = readFileSync(join(ROOT, file), 'utf8');
  } catch (e) {
    return { file, occurrences: [], duplicates: [], skipped: `读不到:${e?.code ?? e}` };
  }
  if (!src.trim()) return { file, occurrences: [], duplicates: [], skipped: '空文件' };
  return scanSource(file, src);
}

/** 扫全部战役 plan。**两维一起出**:节内重号(T10)与跨战役重号(T12)。 */
export function scanCampaignLedgers(files = scopeFiles()) {
  const results = files.map(scanFile);
  const occurrences = results.flatMap((r) => r.occurrences);
  const cross = classifyCrossCampaign(occurrences);
  return {
    files,
    results,
    duplicates: results.flatMap((r) => r.duplicates),
    occurrences,
    skipped: results.filter((r) => r.skipped).map((r) => ({ file: r.file, why: r.skipped })),
    // 第二维(T12):`crossConflicts` 含合法豁免,`crossUnregistered` / `crossStale` 才是要红的
    crossConflicts: cross.conflicts,
    crossUnregistered: cross.unregistered,
    crossStale: cross.stale,
    nextD: nextAvailableId('D', occurrences),
    nextL: nextAvailableId('L', occurrences),
  };
}

/** 人话报告(守卫失败信息与 CLI 共用同一份措辞,免得两处漂)。 */
export function formatDuplicates(duplicates) {
  return duplicates
    .map((d) => [
      `${d.file} · 「${d.sectionTitle}」(标题在第 ${d.section} 行)`,
      `    ${d.id} 重号:`,
      `      第 ${d.firstLine} 行 —— ${d.firstGist}`,
      `      第 ${d.line} 行 —— ${d.gist}`,
    ].join('\n'))
    .join('\n');
}

// ── 第二维:跨战役也要全局唯一(T12) ──────────────────────────────────

/**
 * 三条历史链各自编号的理由。每条豁免都指向其中一条 —— **不写「同上」**:
 * 登记表的价值在于「这一条为什么可以留着」说得出来,说不出来的就该改号。
 */
const WHY_SUPPLIER_X_GROWTH =
  '画线前两条指挥官链并行编号:供应商接入面从 D-01 起,增长与忠诚修复也从 D-01 起,整段重叠。';
const WHY_SUPPLIER_X_RAKEBACK =
  '画线前两条指挥官链并行编号:供应商接入面已用到 D-28,返水按场馆定价另起一条链又从 D-20 起。';
const WHY_SWEEP_X_RAKEBACK =
  '画线前按形态扫全仓开号时取了一次全仓最大值(L-31)就按号段往下写,而返水那条链还在长,'
  + '也长到了 L-32…L-35 —— 「取一次只在那一瞬间正确」的现场标本,本扫描器第二维就是为它装的。';

/**
 * 存量跨战役重号 · 豁免表(冻结于 2026-09-07,裁决 D-70「画线」)。
 *
 * **这是棘轮,不是后门。** 撞了新号请**改号**,不要往这张表里加条目 ——
 * 一张能往里加的豁免表 = 守卫形同虚设。两条断言钉着它(见 test):
 * 条目数只减不增 · 每个条目必须仍然扫得到。
 *
 * 每条登记的是「这个编号被**恰好这两条**战役占用」。第三条战役也来占同一个号,
 * 或其中一边被清理掉,登记就不再成立 —— 两个方向都会红,不会静静地放行。
 */
export const CROSS_CAMPAIGN_EXEMPT = [
  { id: 'D-01', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-02', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-03', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-04', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-05', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-06', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-07', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-08', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-09', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-10', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-11', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-12', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-13', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-14', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-15', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-16', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-17', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-18', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-19', campaigns: ['2026-09-03-供应商接入面', '2026-09-04-增长与忠诚修复'], why: WHY_SUPPLIER_X_GROWTH },
  { id: 'D-20', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-21', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-22', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-23', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-24', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-25', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-26', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-27', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'D-28', campaigns: ['2026-09-03-供应商接入面', '2026-09-07-返水按场馆定价'], why: WHY_SUPPLIER_X_RAKEBACK },
  { id: 'L-32', campaigns: ['2026-09-07-按形态扫全仓', '2026-09-07-返水按场馆定价'], why: WHY_SWEEP_X_RAKEBACK },
  { id: 'L-33', campaigns: ['2026-09-07-按形态扫全仓', '2026-09-07-返水按场馆定价'], why: WHY_SWEEP_X_RAKEBACK },
  { id: 'L-34', campaigns: ['2026-09-07-按形态扫全仓', '2026-09-07-返水按场馆定价'], why: WHY_SWEEP_X_RAKEBACK },
  { id: 'L-35', campaigns: ['2026-09-07-按形态扫全仓', '2026-09-07-返水按场馆定价'], why: WHY_SWEEP_X_RAKEBACK },
];

/** `docs/campaigns/<战役>/plan.md` → `<战役>`;不是战役 plan 返回 null。 */
export function campaignOf(file) {
  const m = /^docs\/campaigns\/([^/]+)\/plan\.md$/.exec(String(file ?? ''));
  return m ? m[1] : null;
}

/** 编号排序键(`D-9` 要排在 `D-10` 前面,字典序会排反)。 */
const orderKey = (id) => {
  const [prefix, n] = String(id).split('-');
  return `${prefix}-${String(Number(n)).padStart(6, '0')}`;
};

/**
 * 下一个可用号 = **全仓已用最大号 + 1**(不建中心分配器,扫描器就是分配依据)。
 *
 * ⚠️ 每新增一条台账行时**当场重新取**;开战役时取一次然后按号段往下写会撞
 * (L-32…L-35 就是这么撞的,见文件头)。
 */
export function nextAvailableId(prefix, occurrences) {
  const used = occurrences
    .filter((o) => String(o.id).startsWith(`${prefix}-`))
    .map((o) => Number(String(o.id).split('-')[1]))
    .filter(Number.isFinite);
  const next = (used.length ? Math.max(...used) : 0) + 1;
  return `${prefix}-${String(next).padStart(2, '0')}`;
}

// ── 取号(D-118 / L-71):master 已提交 + 主树 + 每个 worktree 的未提交台账 ──────

/**
 * 各来源里的全部台账占用(带 `origin`,CLI 用它说出「最大号在哪一处」)。
 *
 * 只认台账定义 —— 与守卫同一套口径:只认战役 plan(`SCOPE`),且只认 `scanSource` 解析出的
 * 表格行第一格开头的编号。所以评审文件里写的示例号(REVIEW 里那个证伪用的 `D-901`)、
 * 正文与第一格中段提到的号都不算:算了会把号往上顶,而顶上去就回不来了。
 * 同一份 plan 在多个来源里各出现一次(master 一份、某个 worktree 里改过的一份)是常态,取最大值不在乎重复。
 */
export function occurrencesFromSources(sources) {
  return (sources ?? [])
    .filter((s) => s && SCOPE.test(String(s.file ?? '')))
    .flatMap((s) => scanSource(s.file, s.text).occurrences.map((o) => ({ ...o, origin: s.origin ?? '' })));
}

/** 取号 · 纯函数:喂若干份 `{ file, text }`,输出下一个可用号(最大号 + 1)。 */
export function nextIdFromSources(prefix, sources) {
  return nextAvailableId(prefix, occurrencesFromSources(sources));
}

/** 某个前缀下编号最大的那一处占用;一个都没有返回 null。 */
export function maxOccurrence(prefix, occurrences) {
  let top = null;
  for (const o of occurrences) {
    if (!String(o.id).startsWith(`${prefix}-`)) continue;
    if (!top || Number(o.id.split('-')[1]) > Number(top.id.split('-')[1])) top = o;
  }
  return top;
}

/** `git worktree list --porcelain -z` 的输出 → `[{ path, bare, prunable }]`(第一条是主树)。 */
export function parseWorktreeList(out) {
  const list = [];
  for (const tok of String(out ?? '').split('\0')) {
    if (tok.startsWith('worktree ')) {
      list.push({ path: tok.slice('worktree '.length), bare: false, prunable: false });
    } else if (list.length && tok === 'bare') {
      list[list.length - 1].bare = true;
    } else if (list.length && tok.startsWith('prunable')) {
      list[list.length - 1].prunable = true;
    }
  }
  return list;
}

/** 已提交来源 ref 的取用优先级(人读的说法,报错与 stderr 用)。 */
export const COMMITTED_REF_ORDER = 'master → origin/HEAD 指向的默认分支 → main';

/**
 * 已提交来源用哪个 ref:① 本地 `master` → ② `origin/HEAD` 指向的默认分支(本地同名分支优先,
 * 没有就用远端跟踪分支本身)→ ③ 本地 `main`。都取不到返回 null(调用方据此拒绝出号)。
 * 只认能解析成提交的 ref:`git init -b main` 后一次都没提交过的 `main` 不算。
 */
export function committedRefOf(root = ROOT) {
  const ok = (ref) => {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
        cwd: root, env: gitEnv(), stdio: ['ignore', 'ignore', 'ignore'],
      });
      return true;
    } catch {
      return false;
    }
  };
  if (ok('refs/heads/master')) return 'master';
  let originHead = '';
  try {
    originHead = execFileSync('git', ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], {
      cwd: root, encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { /* 没设 origin/HEAD:往下一档 */ }
  if (originHead.startsWith('refs/remotes/origin/')) {
    const name = originHead.slice('refs/remotes/origin/'.length);
    if (ok(`refs/heads/${name}`)) return name;
    if (ok(originHead)) return `origin/${name}`;
  }
  if (ok('refs/heads/main')) return 'main';
  return null;
}

const firstLineOf = (e) =>
  String(e?.stderr || e?.message || e).split('\n').map((l) => l.trim()).find(Boolean) ?? String(e);

/**
 * 取号 · 收集来源(CLI 与集成测试共用;判定在上面的纯函数里)。
 *
 * 三处:① `<ref>`(不传则按 `committedRefOf` 自动取)上已提交的 · ② 主树工作区 · ③ `git worktree list` 列出的每个 worktree 工作区。
 * ②③ 读磁盘上的文件,扫描面与守卫同一口径(已跟踪含未提交改动 ∪ 未跟踪但未被忽略)。
 * 从任何一棵 worktree 里调都一样:`git worktree list` 在哪棵树里跑都列出全部。
 *
 * **读不到就说出来,不许静默少扫**:目录已不存在的 worktree 里没东西可读 → `skipped`;
 * 目录还在却读不了、取不到 `<ref>`、或 `<ref>` 上读到 0 份 plan → `unreadable`,CLI 据此拒绝出号。
 */
export function collectLedgerSources(root = ROOT, { ref } = {}) {
  const git = (cwd, args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd, encoding: 'utf8', env: gitEnv(), maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sources = [];
  const skipped = [];
  const unreadable = [];

  // 项目相对仓库根的前缀(如 `betting/`;项目就在仓库根时为空串)。已提交来源与各 worktree 都按它找项目目录。
  // 取法收敛到 `repo-shape.mjs`(T00d):同一份 `--show-prefix` + 归一,环境用本文件剥过 GIT_* 的那份(与下面的 git 命令一致)。
  let prefix = '';
  try {
    prefix = repoShape(root, { env: gitEnv() }).prefix;
  } catch (e) {
    unreadable.push({ where: 'git rev-parse --show-prefix', why: firstLineOf(e) });
  }

  const useRef = ref ?? committedRefOf(root);
  const committed = useRef ? `${useRef}(已提交)` : `已提交来源(${COMMITTED_REF_ORDER})`;
  if (!useRef) {
    unreadable.push({ where: committed, why: `${COMMITTED_REF_ORDER} 一个都取不到` });
  } else {
    try {
      // `--full-tree`:在项目子目录里跑 ls-tree 默认只列当前目录、且路径相对当前目录;要的是仓库根起的全名,再按前缀切。
      const names = git(root, ['ls-tree', '-r', '-z', '--full-tree', '--name-only', useRef])
        .split('\0')
        .filter((f) => f && f.startsWith(prefix) && SCOPE.test(f.slice(prefix.length)));
      for (const f of names) {
        sources.push({ file: f.slice(prefix.length), text: git(root, ['show', `${useRef}:${f}`]), origin: committed });
      }
      if (names.length === 0) {
        unreadable.push({
          where: committed,
          why: `读到 0 份 plan(在 ${useRef} 的 ${prefix || '仓库根'}docs/campaigns/*/plan.md 下)—— 扫描面塌了,不许当成一个号都没有`,
        });
      }
    } catch (e) {
      unreadable.push({ where: committed, why: firstLineOf(e) });
    }
  }

  let worktrees = [];
  try {
    worktrees = parseWorktreeList(git(root, ['worktree', 'list', '--porcelain', '-z']));
  } catch (e) {
    unreadable.push({ where: 'git worktree list', why: firstLineOf(e) });
  }
  worktrees.forEach((w, i) => {
    const where = i === 0 ? `主树工作区 ${w.path}` : `worktree ${w.path}`;
    if (w.bare) { skipped.push({ where, why: 'bare 仓库,没有工作区' }); return; }
    if (!existsSync(w.path)) { skipped.push({ where, why: '目录已不存在(可 git worktree prune)' }); return; }
    const proj = join(w.path, prefix);
    if (!existsSync(proj)) { unreadable.push({ where, why: `项目子目录 ${prefix} 不存在` }); return; }
    try {
      // 在项目子目录里跑 `git ls-files`,输出就是相对项目的路径,与 SCOPE 同一口径。
      for (const f of scopeFiles(SCOPE, proj)) {
        sources.push({ file: f, text: readFileSync(join(proj, f), 'utf8'), origin: where });
      }
    } catch (e) {
      unreadable.push({ where, why: firstLineOf(e) });
    }
  });

  return { sources, skipped, unreadable };
}

/** 每个编号被哪几条战役占用:id -> Map<战役, 该战役里的第一处>。 */
export function crossCampaignOccupancy(occurrences) {
  const byId = new Map();
  for (const o of occurrences) {
    const campaign = campaignOf(o.file);
    if (!campaign) continue; // fixture / 非战役路径:不参与跨战役判定
    if (!byId.has(o.id)) byId.set(o.id, new Map());
    const perCampaign = byId.get(o.id);
    if (!perCampaign.has(campaign)) perCampaign.set(campaign, o);
  }
  return byId;
}

/** 被 >1 条战役占用的编号(占用几次不重要,**占用它的战役有几条**才重要)。 */
export function crossCampaignConflicts(occurrences) {
  const out = [];
  for (const [id, perCampaign] of crossCampaignOccupancy(occurrences)) {
    if (perCampaign.size < 2) continue;
    out.push({ id, campaigns: [...perCampaign.keys()].sort(), hits: [...perCampaign.values()] });
  }
  return out.sort((a, b) => (orderKey(a.id) < orderKey(b.id) ? -1 : 1));
}

/** 豁免键 = 编号 + 恰好这一组战役(组变了就不再是同一条登记)。 */
const exemptKey = (id, campaigns) => `${id}\u0000${[...campaigns].sort().join('\u0000')}`;

/**
 * 把跨战役重号分成三堆:
 * - `unregistered` —— 没登记的(新撞的,或老号又被第三条战役占了)→ **必须红**
 * - `stale`        —— 登记了但现在扫不到的 → **必须红**(过期的通行证)
 * - `conflicts`    —— 全部重号(含合法豁免),供报告用
 */
export function classifyCrossCampaign(occurrences, exempt = CROSS_CAMPAIGN_EXEMPT) {
  const conflicts = crossCampaignConflicts(occurrences);
  const registered = new Set(exempt.map((e) => exemptKey(e.id, e.campaigns)));
  const matched = new Set();
  const unregistered = [];
  for (const c of conflicts) {
    const key = exemptKey(c.id, c.campaigns);
    if (registered.has(key)) matched.add(key);
    else unregistered.push(c);
  }
  const stale = exempt
    .filter((e) => !matched.has(exemptKey(e.id, e.campaigns)))
    .map((e) => ({ ...e, stillConflicts: conflicts.find((c) => c.id === e.id) ?? null }));
  return { conflicts, unregistered, stale };
}

/**
 * 失败信息 · 三件齐(裁决 D-70 第 B 节)。
 *
 * **这条守卫的第一次真实告警,大概率会红在一个不知道「画线」这回事的会话身上**
 * —— 他只会看到一条守卫拦住了他。所以必须说清:撞的号被谁占了 ·
 * 下一个可用号是多少 · **他没做错**。历史只点一句,详情指路,不整段塞进来。
 */
export function formatCrossCampaign(unregistered, occurrences) {
  return unregistered
    .map((c) => {
      const prefix = String(c.id).split('-')[0];
      const lines = [`${c.id} 被 ${c.campaigns.length} 条战役同时占用,而它不在豁免表里:`];
      for (const h of c.hits) {
        lines.push(`      ${h.file}:${h.line} · 「${h.sectionTitle}」 —— ${h.gist}`);
      }
      lines.push(
        `    → 下一个可用号:${nextAvailableId(prefix, occurrences)}(只按本树算;真正取号用 `
        + `\`node scripts/scan-campaign-ledger.mjs --next ${prefix}\`,它还扫 master 与各 worktree 的未提交台账)`,
      );
      lines.push(`      把**你正在写的那条**改成它;另一条别动 —— 改别人战役的 plan 会撞在途文件。`);
      lines.push(
        '    你没做错什么:2026-09-07 画过一条线(裁决 D-70)。在那之前几条指挥官链各自编号,'
        + '32 个老号是历史重号、登记在豁免表里不动;从那之后编号全仓唯一。'
        + '详情见 docs/campaigns/2026-09-07-按形态扫全仓/plan.md 的 D-70。',
      );
      return lines.join('\n');
    })
    .join('\n');
}

/** 过期豁免的报告:说清它是「冲突没了」还是「占用它的战役换了一组」。 */
export function formatStaleExempt(stale) {
  return stale
    .map((e) => {
      const now = e.stillConflicts
        ? `现在占用它的是:${e.stillConflicts.campaigns.join(' | ')}`
        : '现在它已经不是跨战役重号了(某一边被改掉或删掉了)';
      return [
        `${e.id} 的豁免条目已经对不上了:`,
        `      登记的是:${e.campaigns.join(' | ')}`,
        `      ${now}`,
        '      → 冲突真的没了就**删掉这条登记并把冻结值减 1**;是被第三条战役占了就去改那条新的。',
      ].join('\n');
    })
    .join('\n');
}

/**
 * `--next D` / `--next L`:stdout 只印那一个号(可直接 `$(…)` 取用),扫描面与出处印在 stderr。
 * 不带参数的 `--next` 两个一起印,扫描面相同。返回退出码。
 */
function runNext(arg, root = ROOT) {
  const want = arg && !arg.startsWith('--') ? arg.toUpperCase() : null;
  if (want && want !== 'D' && want !== 'L') {
    console.error(`--next 只认 D 或 L,收到:${arg}`);
    return 2;
  }
  const { sources, skipped, unreadable } = collectLedgerSources(root);
  for (const s of skipped) console.error(`  跳过 ${s.where}(${s.why})`);
  if (unreadable.length) {
    console.error('有来源读不到,拒绝出号 —— 少扫一份就可能取到别人已占的号(L-71):');
    for (const u of unreadable) console.error(`  ${u.where}:${u.why}`);
    return 1;
  }
  const occ = occurrencesFromSources(sources);
  console.error(
    `取号扫描面:${sources.length} 份 plan.md,来自 ${new Set(sources.map((s) => s.origin)).size} 处`
    + `(${[...new Set(sources.map((s) => s.origin).filter((o) => o.endsWith('(已提交)')))].join('、') || '已提交来源'}`
    + ' + 主树工作区 + 各 worktree 工作区)',
  );
  for (const p of want ? [want] : ['D', 'L']) {
    const top = maxOccurrence(p, occ);
    if (top) console.error(`  ${p} 目前最大 ${top.id} —— ${top.origin} · ${top.file}:${top.line}`);
  }
  console.log(want ? nextAvailableId(want, occ) : `下一个可用号:${nextAvailableId('D', occ)} · ${nextAvailableId('L', occ)}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--next')) {
  // `--root <项目目录>`:只给测试用(拿构造的仓库形状跑真 CLI,断退出码与 stdout);日常不传,= 本脚本所在项目。
  const ri = process.argv.indexOf('--root');
  process.exitCode = runNext(process.argv[process.argv.indexOf('--next') + 1], ri > 0 ? process.argv[ri + 1] : ROOT);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = scanCampaignLedgers();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(
      `扫描面:${out.files.length} 份 plan.md · 编号占用 ${out.occurrences.length} 处 · `
      + `节内重号 ${out.duplicates.length} 处 · 跨战役重号 ${out.crossConflicts.length} 个`
      + `(其中已豁免 ${out.crossConflicts.length - out.crossUnregistered.length} 个)`,
    );
    console.log(
      `下一个可用号:${out.nextD} · ${out.nextL}(只按本树算;真正取号用 --next D / --next L,`
      + '它还扫 master 与各 worktree 的未提交台账)',
    );
    for (const s of out.skipped) console.log(`  跳过 ${s.file}(${s.why})`);
    if (process.argv.includes('--all')) {
      for (const o of out.occurrences) console.log(`  ${o.file}:${o.line}  ${o.id}  ${o.gist}`);
    }
    if (out.duplicates.length) {
      console.log('\n重号(同一标题节内):');
      console.log(formatDuplicates(out.duplicates));
    }
    if (out.crossUnregistered.length) {
      console.log('\n跨战役重号(未登记 —— 要改号):');
      console.log(formatCrossCampaign(out.crossUnregistered, out.occurrences));
    }
    if (out.crossStale.length) {
      console.log('\n豁免表里对不上的条目:');
      console.log(formatStaleExempt(out.crossStale));
    }
  }
  process.exit(out.duplicates.length + out.crossUnregistered.length + out.crossStale.length ? 1 : 0);
}
