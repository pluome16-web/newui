import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CROSS_CAMPAIGN_EXEMPT,
  campaignOf,
  classifyCrossCampaign,
  collectLedgerSources,
  formatCrossCampaign,
  formatDuplicates,
  formatStaleExempt,
  idOfRow,
  nextAvailableId,
  nextIdFromSources,
  occurrencesFromSources,
  parseWorktreeList,
  committedRefOf,
  scanCampaignLedgers,
  scanSource,
  scopeFiles,
} from '../scripts/scan-campaign-ledger.mjs';

/** 扫描器是 .mjs(要能 `node scripts/scan-campaign-ledger.mjs` 独立跑),这里给它一份类型。 */
type Hit = {
  file: string; id: string; line: number;
  section: number; sectionTitle: string; gist: string;
  firstLine?: number; firstGist?: string;
};
type FileResult = { file: string; occurrences: Hit[]; duplicates: Hit[]; skipped?: string };
type Exempt = { id: string; campaigns: string[]; why: string };
type Conflict = { id: string; campaigns: string[]; hits: Hit[] };
type Stale = Exempt & { stillConflicts: Conflict | null };
type Cross = { conflicts: Conflict[]; unregistered: Conflict[]; stale: Stale[] };
type ScanAll = {
  files: string[]; results: FileResult[];
  duplicates: Hit[]; occurrences: Hit[];
  skipped: { file: string; why: string }[];
  crossConflicts: Conflict[]; crossUnregistered: Conflict[]; crossStale: Stale[];
  nextD: string; nextL: string;
};

/**
 * 守卫 · 战役台账编号不许重号(形态 K 名字漂移)
 *
 * 战役 `docs/campaigns/2026-09-07-按形态扫全仓/` T10,来源教训 **L-36**。
 * 判定实现只有一份:`scripts/scan-campaign-ledger.mjs`(文件头有全部口径)。
 *
 * ── 它守什么 ──────────────────────────────────────────────────────────
 * 战役 plan 里的裁决台账(`D-NN`)与教训台账(`L-NN`)是「裁过的事不许在别的
 * 会话里被重新发明」的唯一载体 —— 别处(派单、分诊清单、提交说明)靠**编号**
 * 引用一条裁定。两条 `D-61` 意味着别处写「按 D-61 执行」时,**执行的人不知道
 * 是哪一条**,而台账的全部价值就在「裁过的事不用再裁一遍」。
 *
 * ── 为什么必须是机器判据,不是又一条纪律 ───────────────────────────────
 * 编号在本战役内撞过三次。第一次之后的归宿写成了一条纪律(「裁决号由指挥官
 * 独占分配」)—— **它没挡住,第二次照撞**。指挥官协议 §6 第三档:同一形态
 * 第二次出现 → 升级成机器判据,不许再写一条纪律。
 * 这与 CLAUDE.md「知识必须落到会红的东西上」是同一条:注释与纪律赌的是
 * 「下次记得读」,而下次是另一个会话。
 *
 * ── 判定单位是「标题节」(为什么不是文件、不是物理表)────────────────────
 * 见扫描器文件头。一句话:按文件判会误报(归宿表/待办表本来就重复列同一条),
 * 按物理表判会漏报(主台账常被说明段落劈成多张表 —— **L-36 撞号所在的那张
 * 台账正好是被劈开的**)。这条是拿真实 9 份 plan 跑出来的,不是想出来的。
 *
 * ── 第二维:跨战役也要全局唯一(T12)──────────────────────────────────
 * **勘误(2026-09-07,T12)**:本注释原写「明确不做:不管跨战役编号连续性…
 * 要不要全局唯一是流程决定,得 PO 定」。PO 已定 —— **要全局唯一**(裁决 D-69),
 * 存量 32 个跨战役重号**画线不改**、登记进豁免表(裁决 D-70)。
 *
 * 现在是**两维**,各自会红,**加维不许把旧的那一维弄哑**:
 *   一维(T10)节内唯一   —— `duplicates`
 *   二维(T12)跨战役唯一 —— `crossUnregistered` / `crossStale`
 *
 * 豁免表是**棘轮不是后门**:条目数冻结(`===`)· 每条必须仍然扫得到。
 * 一张能往里加的豁免表 = 撞了号就登记一下,守卫从此形同虚设 ——
 * 本仓库既有的登记表(`crossTenantSweeps` / `retiredMechanisms`)都不是那么用的。
 */

const all = scanCampaignLedgers() as ScanAll;

/**
 * 前置断言 · 扫描面没塌。
 *
 * 2026-09-07 实测 9 份战役 plan.md。写这个扫描器时**第一版真的塌成了 0**:
 * 战役目录名是中文,`git ls-files` 默认把非 ASCII 路径转义加引号,一条都没匹配上,
 * 而重号检查照样「全绿」。本项目 J 类「覆盖为零」已有 18 个实例,
 * 路径写错导致守卫恒绿是其中最常见的一种。
 */
test('T10 · 扫描面:至少扫到 9 份战役 plan.md(扫到 0 = 扫描面塌了)', () => {
  assert.ok(
    all.files.length >= 9,
    `扫描面塌了:只扫到 ${all.files.length} 份 plan.md(2026-09-07 实测 9 份)。` +
    `先查 scopeFiles 的路径与中文路径转义,别改这个下限。\n扫到的:${all.files.join(', ')}`,
  );
});

/**
 * 前置断言 · **本批的代表性文件真的在集合里**(纪律 ②ᶻ″)。
 *
 * 只断言数量的话,下一次同样会被存量掩盖 —— 「我扫了 9 个文件」
 * 不等于「我扫了要守的那一个」。这里点名本战役自己的 plan:它就是 L-36 的现场。
 */
test('T10 · 扫描面:本战役自己的 plan.md 在集合里', () => {
  const mine = all.files.filter((f) => f.includes('2026-09-07') && f.includes('plan.md'));
  assert.ok(
    mine.length >= 1,
    `没扫到 2026-09-07 的战役 plan.md —— 扫描面对最该守的那份是瞎的。扫到的:${all.files.join(', ')}`,
  );
  const withIds = mine.filter((f) =>
    (all.results.find((r) => r.file === f)?.occurrences.length ?? 0) > 0);
  assert.ok(
    withIds.length >= 1,
    `2026-09-07 的 plan 扫到了,但一个编号都没解析出来(${mine.join(', ')})—— ` +
    '要么台账写法变了、要么解析器坏了,两种都得看一眼,不许直接改断言。',
  );
});

/** 硬守卫:存量 2026-09-07 实测零重号,所以直接拦,不设基线松弛。 */
test('T10 · 战役台账:同一标题节内不许有重复编号', () => {
  assert.equal(
    all.duplicates.length, 0,
    '战役台账出现重号 —— 别处写「按 D-NN 执行」时会不知道是哪一条。\n' +
    '给重复的那条换一个**没被占用过**的新号(编号由指挥官独占分配;' +
    '若一条已进 git 提交信息,以先进 git 的那个为准,改另一条)。\n' +
    formatDuplicates(all.duplicates),
  );
});

/** 读不到 / 空文件只能跳过,不能崩;真跳过了要说出来,别静静地少扫一份。 */
test('T10 · 跳过项要如实报出来(并行会话可能正在写)', () => {
  assert.ok(Array.isArray(all.skipped));
  for (const s of all.skipped) assert.ok(s.file && s.why, `跳过项没说清原因:${JSON.stringify(s)}`);
});

// ── 以下用 fixture 断行为。**不拿真实 plan.md 当唯一样本** ────────────────
// 真实文件会变,今天绿明天红,而且它变绿的原因可能与规则无关
// (守卫与被验对象同源 —— change-discipline 已记在案)。

const DUP = [
  '## 6. 裁决台账(D-60 起)',
  '',
  '| 编号 | 内容 |',
  '|---|---|',
  '| **D-61** | T08 守卫怎么装 |',
  '| **D-62** | 别的事 |',
  '| **D-61** | 两条静默漏发 |',
  '',
].join('\n');

const UNIQUE = [
  '## 6. 裁决台账(D-60 起)',
  '',
  '| 编号 | 内容 |',
  '|---|---|',
  '| **D-61** | T08 守卫怎么装 |',
  '| **D-62** | 别的事 |',
  '| L-33 | 不带粗体的写法 |',
  '',
].join('\n');

test('T10 · 证伪方向一:同一节内重号必须红,且失败信息点名那个编号', () => {
  const r = scanSource('fixture/dup.md', DUP) as FileResult;
  assert.equal(r.duplicates.length, 1, '含重复 D-61 的 fixture 应当被判为 1 处重号');
  assert.equal(r.duplicates[0].id, 'D-61');
  assert.equal(r.duplicates[0].line, 7);
  assert.equal(r.duplicates[0].firstLine, 5);
  const msg = formatDuplicates(r.duplicates);
  assert.match(msg, /D-61/, '失败信息必须点名重复的编号,否则人还得自己去找');
  assert.match(msg, /两条静默漏发/, '失败信息要带摘要,让人一眼看出该改哪一条');
  assert.match(msg, /裁决台账/, '失败信息要说清是哪一节');
});

test('T10 · 证伪方向二:编号唯一时必须绿', () => {
  const r = scanSource('fixture/ok.md', UNIQUE) as FileResult;
  assert.equal(r.duplicates.length, 0, '编号唯一的 fixture 不许报重号(误报会让这条守卫没人看)');
  assert.deepEqual(r.occurrences.map((o) => o.id), ['D-61', 'D-62', 'L-33'],
    '两种写法(`| **D-61** |` 与 `| L-33 |`)都要解析得出来');
});

/**
 * 正文提及不算占用 —— 这一条有专门 fixture(单据 §完成判据 4)。
 * 算了就会误报,而误报的代价是这条守卫从此没人看。
 */
test('T10 · 正文里提到编号不算占用(不许误报)', () => {
  const src = [
    '## 7. 教训台账(L-32 起)',
    '',
    '> 上一轮我把 L-35 写成了 L-34,见 D-61 的处理。',
    '',
    '| 编号 | 内容 |',
    '|---|---|',
    '| L-35 | 真正占用 L-35 的那一行 |',
    '| 见 L-35 与 D-61 的判据 | 第一格中段提到,不算占用 |',
    '',
    '正文再提一次 L-35 和 D-61 也不算。',
  ].join('\n');
  const r = scanSource('fixture/prose.md', src) as FileResult;
  assert.deepEqual(r.occurrences.map((o) => o.id), ['L-35'],
    '只有表格行第一格开头的编号算占用;正文提及与第一格中段提及都不算');
  assert.equal(r.duplicates.length, 0);
  // 单行判定也各钉一条,免得上面那条整体断言掩盖掉某一种形态
  assert.equal(idOfRow('> 上一轮我把 L-35 写成了 L-34'), null, '正文行:不算');
  assert.equal(idOfRow('| 见 L-35 与 D-61 的判据 | x |'), null, '第一格中段:不算');
  assert.equal(idOfRow('| **D-60** | x |'), 'D-60', '粗体写法:算');
  assert.equal(idOfRow('| L-33 | x |'), 'L-33', '朴素写法:算');
  assert.equal(idOfRow('|---|---|'), null, '分隔行:不算');
});

/**
 * **这条是本守卫存在的理由**:L-36 撞号所在的教训台账,中间有一个空行,
 * 物理上是两张表。按物理表判的话这个 fixture 会绿 —— 也就是说
 * 守卫会对**它唯一要防的那次事故**视而不见。
 */
test('T10 · 同一节内被空行劈成两张表时,跨表重号仍要红', () => {
  const src = [
    '## 7. 教训台账(L-32 起)',
    '',
    '| 编号 | 内容 |',
    '|---|---|',
    '| L-35 | 查完到提交之间隔了一次往返 |',
    '',
    '| L-36 | 编号撞车 |',
    '| L-35 | 另一个会话又开了一个 |',
  ].join('\n');
  const r = scanSource('fixture/split.md', src) as FileResult;
  assert.equal(r.duplicates.length, 1, '同一标题节内跨物理表的重号必须抓到');
  assert.equal(r.duplicates[0].id, 'L-35');
});

/**
 * 反方向:不同标题节里重复列同一个编号是**合法**的(主台账一条、
 * 「复盘·逐条核归宿」一条、「待办与去向」一条 —— 同一条裁定的三个视图)。
 * 实测 `2026-09-05-游戏接入生产就绪` 的 L-17…L-25 各出现 2–3 次,全部合法。
 */
test('T10 · 不同标题节里重复列同一编号是归宿表,不许报红', () => {
  const src = [
    '## 5. 教训台账',
    '| L-17 | 原始那条 |',
    '',
    '### 12.3 复盘:教训台账逐条核归宿',
    '| **L-17** 全局配置行让自建租户纪律失效 | 已兑现 |',
    '',
    '## 11. 待办与去向',
    '| **L-17 的守卫单** | 完成 |',
  ].join('\n');
  const r = scanSource('fixture/sections.md', src) as FileResult;
  assert.equal(r.duplicates.length, 0, '跨标题节重复列同一编号是归宿表的正常写法,报红就是误报');
  assert.equal(r.occurrences.length, 3);
});

/** 并行会话可能正在保存 —— 半截内容只能跳过,不许崩(单据 §6 本单专属)。 */
test('T10 · 半截内容 / 空文件 / 残缺表格都不许崩', () => {
  for (const [label, src] of [
    ['空字符串', ''],
    ['只有标题', '## 6. 裁决台账'],
    ['表格写到一半', '## 6. 裁决台账\n| **D-6'],
    ['行里没有第二个竖线', '## 6. 裁决台账\n| **D-61** 还没写完'],
    ['整份没有标题', '| **D-61** | a |\n| **D-62** | b |'],
    ['undefined', undefined as unknown as string],
  ] as const) {
    assert.doesNotThrow(() => scanSource(`fixture/${label}.md`, src), `${label} 不许抛`);
  }
  // 「行里没有第二个竖线」仍要能解析出编号 —— 半截内容也是占用
  const half = scanSource('fixture/half.md', '## x\n| **D-61** 还没写完') as FileResult;
  assert.deepEqual(half.occurrences.map((o) => o.id), ['D-61']);
});

/** 扫描面的形状本身也钉一条:只认战役目录下的 plan.md,别哪天扫到别的东西上去。 */
test('T10 · 扫描面只含 docs/campaigns/*/plan.md', () => {
  for (const f of scopeFiles() as string[]) {
    assert.match(f, /^docs\/campaigns\/[^/]+\/plan\.md$/, `扫描面混进了不该扫的文件:${f}`);
  }
});

// ══ 第二维(T12)· 跨战役也要全局唯一 ═══════════════════════════════════
// 加维**不许把上面那一维弄哑** —— 两维各自会红,收尾时各拆一次证伪。

/**
 * 前置断言 · 第二维的扫描面没塌。
 *
 * 上面那条前置断言数的是**文件**,数不出「跨战役这一维还在不在算」——
 * `crossCampaignConflicts` 若因 `campaignOf` 的正则写错而对每一份 plan 都返回
 * null,冲突数会变成 0,而**主守卫(未登记冲突为 0)当场全绿**。
 * 中文目录名正是最可能写错的那一处(T10 已经在 `git ls-files` 上栽过一次)。
 */
const EXEMPT_FROZEN = 32; // 2026-09-07 实测:D-01…D-19(19)+ D-20…D-28(9)+ L-32…L-35(4)
test('T12 · 前置断言:跨战役重号仍数得出来(数到 0 = 这一维塌了)', () => {
  // ⚠️ 这里是**下限**不是等号。写成「等于豁免表条目数」的话,真出现一个新冲突时
  //    这条前置断言会跟着红,喷一句「这一维塌了」—— 而那时主守卫正**在正常工作**。
  //    前置断言的职责只有一个:证明这一维没空转;它在主守卫红的时候必须保持绿,
  //    否则不知情的人会先去查一个根本不存在的解析器故障(证伪时当场撞到,已改)。
  //    少于 32 的方向由棘轮②(过期豁免)接住,不归这条管。
  assert.ok(
    all.crossConflicts.length >= EXEMPT_FROZEN,
    `跨战役重号只数到 ${all.crossConflicts.length} 个,而画线时实测 ${EXEMPT_FROZEN} 个历史重号还在。\n`
    + '数到 0 的话八成是 campaignOf 对中文目录名解析不出来 —— 这一维整个塌了而主守卫会全绿。',
  );
  const camps = new Set(all.occurrences.map((o) => campaignOf(o.file)).filter(Boolean));
  assert.ok(camps.size >= 5, `只解析出 ${camps.size} 条战役(2026-09-07 实测 5 条):${[...camps].join(', ')}`);
});

/**
 * **主守卫(第二维)**:同一个编号不许被两条战役同时占用 —— 存量 32 个除外。
 *
 * 失败信息三件齐(裁决 D-70 §B):撞的号被谁占了 · 下一个可用号 · **你没做错**。
 * 措辞由扫描器的 `formatCrossCampaign` 出,CLI 与守卫共用一份,免得两处漂。
 */
test('T12 · 战役台账:同一编号不许被两条战役占用(存量 32 个已画线豁免)', () => {
  assert.equal(
    all.crossUnregistered.length, 0,
    '出现了**新的**跨战役重号 —— 别处写「按 D-NN 执行」时不带战役名就指不到唯一一条。\n'
    + formatCrossCampaign(all.crossUnregistered, all.occurrences),
  );
});

/**
 * 棘轮 ① · 豁免表条目数冻结(`===` 不是 `<=`,照 T08 基线锁那套)。
 *
 * **这是本单最容易做错的一处。** 一张能往里加条目的豁免表 = 撞了号就登记一下,
 * 守卫从此形同虚设。写成 `<=` 的话,存量清到 20 之后它仍然放行 33 ——
 * 留下的松弛空间会被悄悄用掉。严格相等让它**永远等于真实,且只能往下走**。
 */
test('T12 · 棘轮:豁免表条目数只减不增(涨了红,降了也红)', () => {
  const now = CROSS_CAMPAIGN_EXEMPT.length as number;
  if (now === EXEMPT_FROZEN) return;
  assert.fail(now > EXEMPT_FROZEN
    ? `豁免表从 ${EXEMPT_FROZEN} 涨到 ${now} —— **豁免表不是用来放新撞的号的**。\n`
      + `你撞的号请改成 ${all.nextD} / ${all.nextL}(按你写的是 D 还是 L 取),不要往这张表里加条目。\n`
      + '这张表冻结于 2026-09-07 的「画线」(裁决 D-70):画线之前的历史重号不改,之后的一律改号。'
    : `豁免表从 ${EXEMPT_FROZEN} 降到 ${now} —— 你清掉了 ${EXEMPT_FROZEN - now} 条历史重号,`
      + `把本文件的 EXEMPT_FROZEN 改成 ${now}(棘轮只能往下走)。\n`
      + '若这是误删而非清理,先确认那几个号真的不再跨战役重号了,而不是登记被顺手删掉了。');
});

/**
 * 棘轮 ② · 每个豁免条目必须**仍然真实存在**。
 *
 * 少了这条,清理掉其中一边之后豁免条目就变成一张**过期的通行证** ——
 * 它会继续放行一个「将来某天又撞回来」的号,而没有任何东西告诉你。
 * 组变了也算对不上(老号又被第三条战役占了 → 那是新冲突,主守卫会同时红)。
 */
test('T12 · 棘轮:豁免表里不许有对不上的条目(过期的通行证)', () => {
  assert.equal(
    all.crossStale.length, 0,
    '豁免表里有条目与现状对不上了:\n' + formatStaleExempt(all.crossStale),
  );
});

/** 登记表的老规矩:每条都要说得出**为什么可以留着**,说不出的就该改号,不许写「同上」。 */
test('T12 · 豁免表每条都有理由,且登记的是恰好两条以上不同战役', () => {
  for (const e of CROSS_CAMPAIGN_EXEMPT as Exempt[]) {
    assert.ok(/^[DL]-\d+$/.test(e.id), `豁免条目编号写法不对:${JSON.stringify(e.id)}`);
    assert.ok((e.why ?? '').trim().length >= 20, `${e.id} 的豁免没写清理由(不许写「同上」):${e.why}`);
    assert.ok(e.campaigns.length >= 2, `${e.id} 的豁免只登记了 ${e.campaigns.length} 条战役 —— 那就不是重号`);
    assert.equal(new Set(e.campaigns).size, e.campaigns.length, `${e.id} 的豁免里战役名重复了`);
  }
  const ids = (CROSS_CAMPAIGN_EXEMPT as Exempt[]).map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, '同一个编号在豁免表里登记了两次');
});

// ── 以下用 fixture 断第二维的行为。战役名**故意用中文**:campaignOf 的正则
//    要是对非 ASCII 目录名解析不出来,这一维会静静地整个失效。

const CAMP_A = 'docs/campaigns/2026-01-01-甲战役/plan.md';
const CAMP_B = 'docs/campaigns/2026-01-02-乙战役/plan.md';
const CAMP_C = 'docs/campaigns/2026-01-03-丙战役/plan.md';
const occOf = (file: string, rows: string[]) =>
  (scanSource(file, ['## 6. 裁决台账', ...rows].join('\n')) as FileResult).occurrences;

test('T12 · 证伪方向一:两条战役占同一个号 → 抓到,且不误伤别的号', () => {
  const occ = [
    ...occOf(CAMP_A, ['| **D-80** | 甲战役的裁定 |', '| **D-81** | 只有甲用 |']),
    ...occOf(CAMP_B, ['| **D-80** | 乙战役另一条裁定 |']),
  ];
  const c = classifyCrossCampaign(occ, []) as Cross;
  assert.deepEqual(c.unregistered.map((x) => x.id), ['D-80'], '只有 D-80 是跨战役重号');
  assert.deepEqual(c.unregistered[0].campaigns, ['2026-01-01-甲战役', '2026-01-02-乙战役'],
    'campaignOf 必须能从中文目录名解析出战役 —— 解析不出来这一维就整个失效了');
});

test('T12 · 证伪方向二:编号全仓唯一时必须绿(误报会让这条守卫没人看)', () => {
  const occ = [
    ...occOf(CAMP_A, ['| **D-80** | 甲 |']),
    ...occOf(CAMP_B, ['| **D-81** | 乙 |']),
  ];
  const c = classifyCrossCampaign(occ, []) as Cross;
  assert.deepEqual(c.unregistered, []);
  assert.deepEqual(c.stale, []);
});

/**
 * **反方向,最要紧的一条**:同一份 plan 里跨标题节重复列同一个编号是
 * 归宿表的正常写法(T10 已钉)。第二维**不许**把它算成跨战役重号 ——
 * 算了的话 9 份真实 plan 会当场喷一大片误报,而这条守卫从此没人看。
 */
test('T12 · 同一战役内重复列同一编号,不算跨战役重号', () => {
  const src = [
    '## 5. 裁决台账',
    '| **D-80** | 原始那条 |',
    '',
    '## 12.3 复盘:逐条核归宿',
    '| **D-80** 那条的归宿 | 已兑现 |',
  ].join('\n');
  const occ = (scanSource(CAMP_A, src) as FileResult).occurrences;
  assert.equal(occ.length, 2, '两处占用都要数出来');
  const c = classifyCrossCampaign(occ, []) as Cross;
  assert.deepEqual(c.unregistered, [], '同一条战役内部的多个视图不是跨战役重号');
});

test('T12 · 豁免命中就放行;而老号被**第三条**战役占了仍要红(组变了)', () => {
  const exempt = [{ id: 'D-80', campaigns: ['2026-01-01-甲战役', '2026-01-02-乙战役'], why: '历史重号' }];
  const two = [
    ...occOf(CAMP_A, ['| **D-80** | 甲 |']),
    ...occOf(CAMP_B, ['| **D-80** | 乙 |']),
  ];
  assert.deepEqual((classifyCrossCampaign(two, exempt) as Cross).unregistered, [],
    '登记过的那一组要放行,否则存量 32 个会天天红');

  const three = [...two, ...occOf(CAMP_C, ['| **D-80** | 丙战役又来占一次 |'])];
  const c3 = classifyCrossCampaign(three, exempt) as Cross;
  assert.deepEqual(c3.unregistered.map((x) => x.id), ['D-80'],
    '豁免登记的是「恰好这两条」;第三条战役来占是**新**冲突,必须红');
  assert.equal(c3.stale.length, 1, '同时那条两战役的登记也对不上了,要提示');
});

test('T12 · 登记的冲突消失了 → 豁免条目要红(不许留过期的通行证)', () => {
  const exempt = [{ id: 'D-80', campaigns: ['2026-01-01-甲战役', '2026-01-02-乙战役'], why: '历史重号' }];
  const occ = occOf(CAMP_A, ['| **D-80** | 乙战役那条已经改成别的号了 |']);
  const c = classifyCrossCampaign(occ, exempt) as Cross;
  assert.equal(c.stale.length, 1, '冲突没了,登记就该被清掉 —— 留着会放行一个将来撞回来的号');
  assert.equal(c.stale[0].stillConflicts, null);
  assert.match(formatStaleExempt(c.stale), /删掉这条登记/, '要说清该怎么办');
});

/**
 * 失败信息三件齐 —— **用真实场景验**(裁决 D-70 §B / 单据判据 9)。
 *
 * 场景不是编的:画线之后本战役与返水按场馆定价的下一个可用号都是 L-38,
 * 而返水那条链刚用到 L-35,**它下次自然会写 L-36 并当场红**。
 * 那个会话不知道「画线」这回事,只会看到一条守卫拦住了他 ——
 * 所以失败信息必须让他**不用来问就能自己解决**。
 */
test('T12 · 失败信息三件齐(拿「返水战役下一轮写 L-36」这个真实场景验)', () => {
  const sim = [...all.occurrences, {
    file: 'docs/campaigns/2026-09-07-返水按场馆定价/plan.md', id: 'L-36', line: 214,
    section: 200, sectionTitle: '8. 教训台账', gist: '某条新教训',
  }];
  const c = classifyCrossCampaign(sim) as Cross;
  assert.deepEqual(c.unregistered.map((x) => x.id), ['L-36'], '这个场景必须红');
  const msg = formatCrossCampaign(c.unregistered, sim);

  // 一件:撞的号被谁占了(两边都要点名到文件与行)
  assert.match(msg, /L-36/, '要点名撞的那个号');
  assert.match(msg, /2026-09-07-返水按场馆定价\/plan\.md:214/, '要点名他自己写的那一处');
  assert.match(msg, /2026-09-07-按形态扫全仓\/plan\.md:\d+/, '要点名被谁先占了');
  // 二件:下一个可用号 —— 直接给数,别让人自己扫一遍。
  // 不钉具体数字:sim 搭在全仓实时扫描上,任何会话合法取走新号这里就会漂
  // (2026-09-08 实撞:返水勘误让号到 L-41,这里硬编码的 L-38 当场过期)。
  // 号算得对不对由下面那条合成夹具的「全仓最大 + 1」单独钉。
  assert.match(msg, /下一个可用号:L-\d+/, '必须直接给出下一个可用号');
  assert.ok(!/下一个可用号:D-/.test(msg), 'L 的冲突不许给 D 的号');
  // 三件:一句「你没做错」+ 指路,而不是把整段历史塞进来
  assert.match(msg, /你没做错/, '第一次真实告警大概率红在不知情的会话身上,要先说这句');
  assert.match(msg, /D-70/, '要指向裁决 D-70,详情别整段塞进失败信息');
  assert.ok(msg.split('\n').length <= 12, `失败信息太长了(${msg.split('\n').length} 行)—— 长了没人读`);
});

test('T12 · 下一个可用号 = 全仓最大 + 1(不是每条战役各自的最大)', () => {
  const occ = [
    ...occOf(CAMP_A, ['| **D-80** | 甲 |']),
    ...occOf(CAMP_B, ['| **D-95** | 乙用到更大的号 |', '| L-07 | 乙的教训 |']),
  ];
  assert.equal(nextAvailableId('D', occ), 'D-96', '甲战役下一条也得从全仓最大 + 1 取,不能取自己那条链的');
  assert.equal(nextAvailableId('L', occ), 'L-08', '两位数补零,与既有写法一致');
  assert.equal(nextAvailableId('D', []), 'D-01', '一个都没有时从 01 起');
  // 排序键:D-9 与 D-10 —— 字典序会把 D-9 排在后面,取最大必须按数值
  assert.equal(nextAvailableId('D', occOf(CAMP_A, ['| **D-9** | a |', '| **D-10** | b |'])), 'D-11');
});

test('T12 · campaignOf 只认战役 plan(fixture 与别的文档不参与跨战役判定)', () => {
  assert.equal(campaignOf(CAMP_A), '2026-01-01-甲战役', '中文目录名要解析得出来');
  assert.equal(campaignOf('docs/campaigns/2026-09-07-按形态扫全仓/task-12-编号全局唯一.md'), null,
    '派单不是台账 —— 它引用编号是正常的,算进去会满仓误报');
  assert.equal(campaignOf('docs/roadmap.md'), null);
  assert.equal(campaignOf('fixture/dup.md'), null, 'T10 的 fixture 不许被卷进第二维');
  assert.equal(campaignOf(undefined as unknown as string), null);
});

test('T12 · 半截内容 / 空表也不许让第二维崩', () => {
  assert.doesNotThrow(() => classifyCrossCampaign([], []));
  assert.doesNotThrow(() => classifyCrossCampaign(occOf(CAMP_A, ['| **D-8'])));
  assert.doesNotThrow(() => formatCrossCampaign([], []));
  assert.doesNotThrow(() => formatStaleExempt([]));
});

// ══ D-118 · 取号(来源教训 L-71):扫 master + 主树 + 每个 worktree 的未提交台账 ══════
// 撞号发生在提交之前 —— 一个指挥官的台账没提交、只躺在它自己的 worktree 里,别人取号时看不到。
// 上面两维守卫在提交时才会响,所以取号本身要看得见「别人手里还没提交的号」。

type Source = { file: string; text: string; origin?: string };
type Collected = {
  sources: Source[];
  skipped: { where: string; why: string }[];
  unreadable: { where: string; why: string }[];
};
const planOf = (rows: string[]) => ['## 6. 裁决台账', '', '| 编号 | 内容 |', '|---|---|', ...rows, ''].join('\n');

test('D-118 · 取号纯函数:只存在于另一个 worktree(未提交)的台账,它的号也要算进去', () => {
  const committed: Source = {
    file: CAMP_A, origin: 'master(已提交)',
    text: planOf(['| **D-118** | 已进 master 的裁决 |', '| L-74 | 已进 master 的教训 |']),
  };
  const otherWorktree: Source = {
    file: CAMP_B, origin: 'worktree /tmp/别人的指挥官',
    text: planOf(['| **D-130** | 只在别人 worktree 里、还没提交 |', '| L-80 | 只在别人 worktree 里的教训 |']),
  };
  assert.equal(nextIdFromSources('D', [committed]), 'D-119', '只看 master 时是 D-119(对照组)');
  assert.equal(nextIdFromSources('D', [committed, otherWorktree]), 'D-131',
    'L-71 的形态:别人没提交的 D-130 必须被算进去,否则取到的 D-119…D-130 会和他撞');
  assert.equal(nextIdFromSources('L', [committed, otherWorktree]), 'L-81');
  assert.equal(nextIdFromSources('D', []), 'D-01', '一个来源都没有时从 01 起');
});

/**
 * 只认台账定义。已知的反例是真实存在的:`docs/reviews/REVIEW-按形态扫全仓-2026-09-10.md` §5.5
 * 记录证伪时把 `**D-01**` 改成过 `**D-901**` —— 那是示例号,不是定义。算进去的话下一个号会被
 * 顶到 D-902,而且再也回不来。
 */
test('D-118 · 取号只认台账定义:评审文件里的示例号 D-901、正文与第一格中段提到的号都不算', () => {
  const reviewRow = '| ④ 过期通行证:把供应商接入面 plan 的 `**D-01**` 改成 `**D-901**` | EXIT=1 | 棘轮红 |';
  const sources: Source[] = [
    { file: CAMP_A, text: planOf(['| **D-118** | 真的台账定义 |']) },
    // ① 评审文件不在扫描面(不是战役 plan)—— 即使有人把 D-901 写在它某行第一格开头也不算
    { file: 'docs/reviews/REVIEW-按形态扫全仓-2026-09-10.md', text: [reviewRow, '| **D-901** | 假如写在第一格开头 |'].join('\n') },
    // ② 同一行原样出现在战役 plan 里:编号在第一格中段,不算;正文 / 引用块里提到也不算
    { file: CAMP_B, text: `${planOf([reviewRow])}\n正文里再提一次示例号 D-901。\n> 引用块里的 D-901 同样不算\n` },
  ];
  assert.deepEqual((occurrencesFromSources(sources) as Hit[]).map((o) => o.id), ['D-118'],
    '只有 D-118 是台账定义;D-901 出现了 5 次,一次都不许算');
  assert.equal(nextIdFromSources('D', sources), 'D-119', '示例号不许把下一个号顶到 D-902');
});

test('D-118 · parseWorktreeList:按 `git worktree list --porcelain -z` 的真实形状解析(含 detached / bare / prunable)', () => {
  const out = [
    'worktree /repo', 'HEAD aaa', 'branch refs/heads/master', '',
    'worktree /tmp/某会话/scratchpad/merge-t10', 'HEAD bbb', 'detached', '',
    'worktree /tmp/gone', 'HEAD ccc', 'branch refs/heads/x', 'prunable gitdir file points to non-existent location', '',
    'worktree /srv/bare.git', 'bare', '', '',
  ].join('\0');
  assert.deepEqual(parseWorktreeList(out), [
    { path: '/repo', bare: false, prunable: false },
    { path: '/tmp/某会话/scratchpad/merge-t10', bare: false, prunable: false },
    { path: '/tmp/gone', bare: false, prunable: true },
    { path: '/srv/bare.git', bare: true, prunable: false },
  ]);
  assert.deepEqual(parseWorktreeList(''), []);
  assert.deepEqual(parseWorktreeList(undefined as unknown as string), []);
});

/**
 * **集成:三处来源各自都要被看见**,真建一个 git 仓库 + 一个 worktree 来验。
 * 纯函数那条喂的是造好的来源,**证明不了收集器真的去扫了 worktree** —— 拿掉扫 worktree 那一步,
 * 纯函数照样绿。这一条才是那一步的守卫(D-118 要求:拿掉它必须红)。
 *
 * 布局故意让每一处**只有它自己**有某个号,拿掉任何一处都会少一个号:
 *   · master 上已提交甲战役(D-10 / L-05),而主树与 worktree 都停在**没有**这份文件的分支上
 *     → 只有「读 master」看得见;
 *   · 主树工作区里有未跟踪的乙战役(D-20);
 *   · 另一个 worktree 里有未跟踪的丙战役(D-50 / L-30)→ 只有「扫 worktree」看得见。
 * 目录名用中文:`core.quotepath` 那个坑(本守卫第一版扫描面塌成 0)在 ls-tree 上一样会踩。
 */
test('D-118 · 取号收集器:master 已提交 / 主树未提交 / 另一个 worktree 未提交,三处各自都要被看见', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-next-'));
  try {
    const repo = join(dir, 'repo');
    const wt = join(dir, 'wt');
    mkdirSync(repo);
    const env = { ...process.env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
    const git = (cwd: string, ...args: string[]) => execFileSync('git', [
      '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
      ...args,
    ], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    const put = (root: string, rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    const [relA, relB, relC] = [CAMP_A, CAMP_B, CAMP_C];

    git(repo, 'init', '-q', '-b', 'master');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
    git(repo, 'branch', 'side');
    put(repo, relA, planOf(['| **D-10** | 只在 master 上 |', '| L-05 | 只在 master 上 |']));
    git(repo, 'add', relA);
    git(repo, 'commit', '-q', '-m', 'ledger on master');
    git(repo, 'switch', '-q', 'side');
    put(repo, relB, planOf(['| **D-20** | 主树工作区里未提交 |']));
    git(repo, 'worktree', 'add', '-q', '--detach', wt, 'side');
    put(wt, relC, planOf(['| **D-50** | 只在另一个 worktree 里、未提交 |', '| L-30 | 只在另一个 worktree 里 |']));

    const got = collectLedgerSources(repo) as Collected;
    assert.deepEqual(got.unreadable, [], `不该有读不到的来源:${JSON.stringify(got.unreadable)}`);
    const idsFrom = (pick: (origin: string) => boolean) =>
      (occurrencesFromSources(got.sources.filter((s) => pick(s.origin ?? ''))) as Hit[]).map((o) => o.id).sort();

    assert.deepEqual(idsFrom((o) => o.startsWith('master')), ['D-10', 'L-05'],
      '「读 master 上已提交的」这一步必须在:甲战役只在 master 上,主树与 worktree 都看不到');
    assert.deepEqual(idsFrom((o) => o.startsWith('主树工作区')), ['D-20'],
      '「读主树工作区」这一步必须在:乙战役只以未跟踪文件躺在主树里');
    assert.deepEqual(idsFrom((o) => o.startsWith('worktree ')), ['D-50', 'L-30'],
      '「扫 git worktree list 列出的每个 worktree」这一步必须在:丙战役只在另一个 worktree 里、未提交 —— L-71 撞号的现场');

    assert.equal(nextIdFromSources('D', got.sources), 'D-51', '下一个裁决号必须越过别人 worktree 里未提交的 D-50');
    assert.equal(nextIdFromSources('L', got.sources), 'L-31');

    // 从那个 worktree 里调也要看到同样三处(`git worktree list` 在哪棵树里跑都列全部)——
    // 指挥官常年在 worktree 里干活,只在主树里调得对的话等于没修。
    const fromWt = collectLedgerSources(wt) as Collected;
    assert.equal(nextIdFromSources('D', fromWt.sources), 'D-51', '从 worktree 里取号也要看到主树与 master');
    assert.equal(nextIdFromSources('L', fromWt.sources), 'L-31');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 原判定「where 必须以 master 开头」改了:已提交来源的 ref 现在按 master → origin/HEAD → main 自动取(L-213),
// 「没有 master」不再等于「取不到」。这条守的那件事不变 —— **一个已提交 ref 都取不到就必须报出来** ——
// 用一次提交都没有的仓库(`main` 是未出生分支,解析不成提交)来造「都取不到」。
test('D-118 · 取号收集器:一个已提交 ref 都取不到就进 unreadable(CLI 据此拒绝出号),不许静默少扫', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-next-noref-'));
  try {
    const env = { ...process.env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env, stdio: 'pipe' });
    const got = collectLedgerSources(dir) as Collected;
    assert.equal(got.unreadable.length, 1, '没有任何可用的已提交 ref 时必须报出来,而不是当成「一个号都没有」');
    assert.match(got.unreadable[0].where, /^已提交来源/);
    assert.match(got.unreadable[0].why, /一个都取不到/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ══ L-213 · 仓库形状不写死:项目在子目录、没有 master 分支 ══════════════════════════
// 本仓库实形:git 根在上一层、项目在 `betting/`、主分支叫 `main`。旧实现在这里默认拒绝出号,
// 换个 ref 又静默读到 0 份、出 `D-01`。fixture 用构造的仓库(不拿真实仓库当唯一样本),
// 并且跑**真 CLI**(`--root` 指到 fixture)断退出码与 stdout —— 「不印号」是 CLI 的行为,纯函数断不到。

const SCANNER = join(dirname(new URL(import.meta.url).pathname), '..', 'scripts', 'scan-campaign-ledger.mjs');
const cleanGitEnv = () => {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  return env;
};
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
  ...args,
], { cwd, env: cleanGitEnv(), encoding: 'utf8', stdio: 'pipe' });
const putFile = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** 跑真 CLI:返回退出码、stdout、stderr(不抛)。 */
const runCli = (args: string[]) => {
  const r = spawnSync(process.execPath, [SCANNER, ...args], { env: cleanGitEnv(), encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('L-213 · 项目在子目录、没有 master:已提交的 D-05 要读到,出号 D-06(真 CLI)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-subdir-'));
  try {
    const repo = join(dir, 'repo');
    const proj = join(repo, 'proj');
    mkdirSync(proj, { recursive: true });
    gitIn(repo, 'init', '-q', '-b', 'main');
    putFile(proj, CAMP_A, planOf(['| **D-05** | 已提交在 main、项目子目录里 |', '| L-02 | 同上 |']));
    gitIn(repo, 'add', '.');
    gitIn(repo, 'commit', '-q', '-m', 'ledger in subdir on main');
    // 那份 plan 已提交,工作区里也有同一份(已跟踪)——「工作区扫描」单独也能出 D-06,
    // 所以要断已提交来源真的读到了,就得按 origin 看,不能只看号。
    const got = collectLedgerSources(proj) as Collected;
    assert.deepEqual(got.unreadable, [], `不该有读不到的来源:${JSON.stringify(got.unreadable)}`);
    const committedIds = (occurrencesFromSources(got.sources.filter((s) => (s.origin ?? '').startsWith('main(已提交)'))) as Hit[])
      .map((o) => o.id).sort();
    assert.deepEqual(committedIds, ['D-05', 'L-02'], '已提交来源(自动取到 main)必须读到子目录里的那份 plan —— 路径要补前缀');
    assert.ok(got.sources.some((s) => (s.origin ?? '').startsWith('主树工作区')), '主树工作区扫描也要在子目录里找到 plan');

    const d = runCli(['--next', 'D', '--root', proj]);
    assert.equal(d.code, 0, `CLI 应出号,stderr:${d.err}`);
    assert.equal(d.out.trim(), 'D-06');
    assert.match(d.err, /main\(已提交\)/, 'stderr 要说出已提交来源用的是哪个 ref');
    const l = runCli(['--next', 'L', '--root', proj]);
    assert.equal(l.out.trim(), 'L-03');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L-213 · 同一形状下已提交来源读到 0 份 plan → 拒绝出号(非 0 退出、不印号),报错点名「读到 0 份」', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-subdir-zero-'));
  try {
    const repo = join(dir, 'repo');
    const proj = join(repo, 'proj');
    mkdirSync(proj, { recursive: true });
    gitIn(repo, 'init', '-q', '-b', 'main');
    putFile(proj, 'README.md', 'x\n');
    gitIn(repo, 'add', '.');
    gitIn(repo, 'commit', '-q', '-m', 'no ledger committed');
    // 工作区里有一份未提交的 plan:只看工作区会出 D-08 —— 正是「已提交那一半塌了却照样出号」的形状。
    putFile(proj, CAMP_A, planOf(['| **D-07** | 只在工作区、未提交 |']));

    const got = collectLedgerSources(proj) as Collected;
    assert.equal(got.unreadable.length, 1, `已提交来源读到 0 份必须进 unreadable:${JSON.stringify(got.unreadable)}`);
    assert.match(got.unreadable[0].where, /^main\(已提交\)/);
    assert.match(got.unreadable[0].why, /读到 0 份/);

    const r = runCli(['--next', 'D', '--root', proj]);
    assert.notEqual(r.code, 0, '扫描面塌了必须非 0 退出');
    assert.equal(r.out, '', `不许印号,实际 stdout:${JSON.stringify(r.out)}`);
    assert.match(r.err, /读到 0 份/, '报错要点名「读到 0 份」这一项');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L-213 · 已提交 ref 的优先级:master → origin/HEAD 指向的默认分支 → main', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-refpick-'));
  try {
    const up = join(dir, 'up');
    mkdirSync(up);
    gitIn(up, 'init', '-q', '-b', 'trunk');
    gitIn(up, 'commit', '-q', '--allow-empty', '-m', 'root');
    const clone = join(dir, 'clone');
    gitIn(dir, 'clone', '-q', up, clone);
    // 克隆后:本地 trunk、origin/HEAD → origin/trunk。再造一个本地 main,优先级要选 trunk 而不是 main。
    gitIn(clone, 'branch', 'main');
    assert.equal(committedRefOf(clone), 'trunk', 'origin/HEAD 指向的默认分支优先于 main');
    gitIn(clone, 'branch', '-q', '-m', 'trunk', 'other');
    gitIn(clone, 'switch', '-q', 'main');
    assert.equal(committedRefOf(clone), 'origin/trunk', '本地没有同名分支时用远端跟踪分支本身');
    gitIn(clone, 'remote', 'set-head', 'origin', '-d');
    assert.equal(committedRefOf(clone), 'main', '没有 origin/HEAD 时退到 main');
    gitIn(clone, 'branch', 'master');
    assert.equal(committedRefOf(clone), 'master', '有 master 永远先用 master');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
