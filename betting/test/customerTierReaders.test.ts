import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { repoFiles } from './scanFiles';

/**
 * 客户评级(L1–L4)的**读者清单**守卫(战役「风控与审计整改」T08,盘点 #22,裁决 D-310 ③)。
 *
 * 评级是 PO 刻意定的「只看不用」:不进营销圈人、不碰 VIP、不参与提现判定
 * (`docs/product-architecture.md` 客户评级那段)。原来钉它的只有
 * `scripts/e2e-user-scoring.ts` ⑨ —— 那条数的是「评级跑完账本有没有多出分录」,
 * 它证明的是**评级自己不发钱**;而有人把评级接进提现判定或圈人条件时,
 * 评级自己跑照样零分录,⑨ 照样绿。本文件管另一半:**谁在读评级数据**。
 *
 * 判据两条:
 *  ① `src/` 下凡是读评级数据的文件,必须在 `READERS` 登记表里,并写一句为什么它可以读;
 *  ② 路径命中资金 / 圈人面(`FORBIDDEN_PATH_WORDS`)的文件,**登记了也红** ——
 *     否则「登记一下」就成了接闸的通行证。
 *
 * 「读评级数据」按 AST 认,注释天然不算,名字按完整标识符比(`effectiveTierLabel` 不是 `effectiveTier`):
 *  · import —— 模块名(路径最后一段)是 `scoring` 或 `scoringXxx` 的 import / export-from /
 *    动态 import / require。`riskScoring` 这类「以 scoring 结尾」的不算(它不是评级模块);
 *  · model —— 标识符 `userScore` / `userScoreHistory`(Prisma 访问器)、`customerScore`
 *    (User 上的关系名,where / include 都走它)、`UserScore` / `UserScoreHistory`(类型);
 *  · field —— 标识符或字符串键 `effectiveTier` / `candidateTier`;
 *  · rawSql —— 字符串 / 模板里出现带双引号的表名 `"UserScore"` / `"UserScoreHistory"`
 *    (裸 SQL 只能这么写表名)。`reporting.ts` 捕获排除表里那种单引号表名清单**不算读** ——
 *    它是「这张表不上报中心」的名单,而那条排除理由本身就写着「前提是评级不接发钱路径」。
 *
 * 接受的口子(写明,别当它是全覆盖):
 *  · 只扫 `src/`。`scripts/` 里的 E2E / 回填天然要读评级;
 *  · 间接读取看不见:一个已登记的读者把评级算出来、再经它**自己的**导出函数交给资金路径 ——
 *    那条链上资金路径 import 的是登记读者,而不是 `scoring*`。第三道判据(登记的「通道」)
 *    与 `onlyNames` 只能收窄登记读者自己能读什么,收不住它往外给什么;
 *  · 通过接口(`fetch('/api/admin/user-scoring')`)取数的不算读 —— 那条路只有后台页。
 */

const ROOT = join(__dirname, '..');
const SELF = 'test/customerTierReaders.test.ts';

type Channel = 'import' | 'model' | 'field' | 'rawSql';

interface Reader {
  file: string;
  /** 为什么它可以读(一句人话,至少 10 个字) */
  why: string;
  /** 它用到的读取方式,须与实际逐项相等:多用一种即红(新接了一种读法)、少用一种也红(宽登记会静默放行将来那一种) */
  channels: Channel[];
  /** 可选:从评级模块只许 import 这几个名字(`*` = 整模块 / 动态 import) */
  onlyNames?: string[];
}

/** 评级数据的合法读者。加一条之前先读文件头:资金与圈人路径登记了也不放行。 */
const READERS: Reader[] = [
  // ── 评级模块本体 ──
  { file: 'src/lib/scoringConfig.ts', why: '评级模块本体:打分口径配置的读写与校验', channels: ['import'] },
  { file: 'src/lib/scoringEngine.ts', why: '评级模块本体:每日批算与月度评审,写 UserScore 的唯一处', channels: ['import', 'model', 'field'] },
  { file: 'src/lib/scoringMetrics.ts', why: '评级模块本体:七项指标的取数', channels: ['import'] },
  { file: 'src/lib/scoringReferenceDist.ts', why: '评级模块本体:参考分布的构建与版本化', channels: ['import'] },
  { file: 'src/lib/scoringView.ts', why: '评级模块本体:后台评级页的读侧(分布、五档卡、L4 待审队列)', channels: ['import', 'model', 'field'] },
  // ── 后台「高级权重打分项」页 ──
  { file: 'src/app/admin/user-scoring/page.tsx', why: '后台评级页首屏直出,只展示', channels: ['import'] },
  { file: 'src/app/admin/user-scoring/UserScoringClient.tsx', why: '后台评级页客户端,只用档位文案与常量', channels: ['import'] },
  { file: 'src/app/api/admin/user-scoring/route.ts', why: '后台评级页的接口:保存配置、预演、重算、L4 人工审核', channels: ['import', 'model', 'field'] },
  // ── 后台用户列表的「客户等级」筛选 + 用户详情里那一格(只看不用) ──
  // 2026-10-04(PRD user-list-funds §3.3):列表上那一列收进了用户详情;数据仍由列表读侧随行下发。
  { file: 'src/lib/adminUserList.ts', why: '后台用户列表的「客户等级」筛选与随行下发的生效档(用户详情那一格读它),只展示生效档', channels: ['import', 'model', 'field'] },
  { file: 'src/app/admin/users/UsersManager.tsx', why: '后台用户列表的「客户等级」筛选下拉,只用档位文案', channels: ['import'] },
  { file: 'src/app/admin/users/Profile360Drawer.tsx', why: '用户详情「客户等级」一格,只用档位文案与颜色', channels: ['import'] },
  // ── 定时任务调度器:只负责按时触发批算与评审,不读结果 ──
  {
    file: 'src/lib/scheduler.ts',
    why: '定时任务调度器:按时触发每日批算与月度评审,不读评级结果',
    channels: ['import'],
    onlyNames: ['refreshScoresAll', 'reviewScoresAll'],
  },
];

/**
 * 资金 / 圈人面的路径词(按路径小写子串比)。任务单要求的 11 个之外补了同一面上的几个:
 * bonus / reward / payout(发钱)· campaign / audience(圈人)· checkin / commission(签到、返佣)。
 */
const FORBIDDEN_PATH_WORDS: string[] = [
  'promo', 'segment', 'withdraw', 'risk', 'vip', 'rebate', 'cashback', 'referral',
  'wallet', 'deposit', 'ledger',
  'bonus', 'reward', 'payout', 'campaign', 'audience', 'checkin', 'commission',
];

const MODEL_NAMES = new Set(['userScore', 'userScoreHistory', 'customerScore', 'UserScore', 'UserScoreHistory']);
const FIELD_NAMES = new Set(['effectiveTier', 'candidateTier']);
const RAW_SQL = /"UserScore(History)?"/;
const SCORING_MODULE = /(^|\/)scoring([A-Z][A-Za-z0-9]*)?(\.tsx?)?$/;

interface Finding {
  file: string;
  channels: Set<Channel>;
  /** 从评级模块 import 进来的名字(`*` = 整模块 / 动态 import / require) */
  importedNames: Set<string>;
  /** 命中的具体名字,报错用 */
  hits: Set<string>;
}

/** 单个文件:读没读评级数据、怎么读的。没读返回 null。 */
function scanSource(file: string, text: string): Finding | null {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const f: Finding = { file, channels: new Set(), importedNames: new Set(), hits: new Set() };

  const onModule = (spec: ts.Expression | undefined, clause?: ts.ImportClause | ts.NamedExports) => {
    if (!spec || !ts.isStringLiteralLike(spec) || !SCORING_MODULE.test(spec.text)) return;
    f.channels.add('import');
    f.hits.add(`import ${spec.text}`);
    if (!clause) { f.importedNames.add('*'); return; }
    if (ts.isImportClause(clause)) {
      if (clause.name) f.importedNames.add('default');
      const nb = clause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) f.importedNames.add('*');
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) f.importedNames.add((el.propertyName ?? el.name).text);
    } else {
      for (const el of clause.elements) f.importedNames.add((el.propertyName ?? el.name).text);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      onModule(node.moduleSpecifier, node.importClause ?? undefined);
    } else if (ts.isExportDeclaration(node)) {
      onModule(node.moduleSpecifier, node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause : undefined);
    } else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      onModule(node.arguments[0]);
    } else if (ts.isExternalModuleReference(node)) {
      onModule(node.expression);
    } else if (ts.isIdentifier(node)) {
      if (MODEL_NAMES.has(node.text)) { f.channels.add('model'); f.hits.add(node.text); }
      if (FIELD_NAMES.has(node.text)) { f.channels.add('field'); f.hits.add(node.text); }
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const t = node.text;
      if (FIELD_NAMES.has(t)) { f.channels.add('field'); f.hits.add(`'${t}'`); }
      const m = RAW_SQL.exec(t);
      if (m) { f.channels.add('rawSql'); f.hits.add(m[0]); }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return f.channels.size > 0 ? f : null;
}

function forbiddenWordOf(file: string, words: string[]): string | undefined {
  const p = file.toLowerCase();
  return words.find((w) => p.includes(w));
}

/** 纯判定:给定扫描结果、登记表、禁止词表,返回全部违规(空 = 通过)。 */
function judge(findings: Finding[], registry: Reader[], words: string[]): string[] {
  const out: string[] = [];
  const byFile = new Map<string, Reader>();
  for (const r of registry) {
    if (byFile.has(r.file)) out.push(`登记表重复:${r.file} 登记了两次`);
    byFile.set(r.file, r);
    if (r.why.trim().length < 10) out.push(`登记表 ${r.file} 的理由太短(「${r.why}」):要写清它为什么可以读评级`);
    const w = forbiddenWordOf(r.file, words);
    if (w) out.push(`${r.file} 位于资金 / 圈人路径(路径含「${w}」),登记了也不放行 —— 客户评级不接任何发钱与圈人路径(PO 定)`);
  }
  const seen = new Set<string>();
  for (const f of findings) {
    seen.add(f.file);
    const hits = [...f.hits].join('、');
    const r = byFile.get(f.file);
    if (!r) {
      const w = forbiddenWordOf(f.file, words);
      out.push(`未登记的评级读者:${f.file}(读到了 ${hits})`
        + (w ? `;且它位于资金 / 圈人路径(路径含「${w}」),登记也不放行` : ';要读就在 READERS 里登记并写明理由'));
      continue;
    }
    const extra = [...f.channels].filter((c) => !r.channels.includes(c));
    if (extra.length) out.push(`${f.file} 用了登记之外的读取方式 ${extra.join('/')}(读到了 ${hits})`);
    // 反方向:登记了却没用到的读取方式要删掉 —— 宽登记会静默放行将来新接的那一种
    const unused = r.channels.filter((c) => !f.channels.has(c));
    if (unused.length) out.push(`登记表陈旧:${f.file} 登记了 ${unused.join('/')} 但实际没用到,把它从 channels 里删掉`);
    if (r.onlyNames) {
      const bad = [...f.importedNames].filter((n) => !r.onlyNames!.includes(n));
      if (bad.length) out.push(`${f.file} 从评级模块 import 了登记之外的名字 ${bad.join('、')}(只许 ${r.onlyNames.join('、')})`);
    }
  }
  for (const r of registry) {
    if (!seen.has(r.file)) out.push(`登记表陈旧:${r.file} 已不再读评级数据(或文件已不存在),把这条删掉`);
  }
  return out;
}

// ─────────────────────────────── 真仓库 ───────────────────────────────

const SCAN_SET = repoFiles(/^(src|test)\/.*\.tsx?$/);
const SRC_FILES = SCAN_SET.filter((f) => f.startsWith('src/'));
const FINDINGS = SRC_FILES
  .map((f) => scanSource(f, readFileSync(join(ROOT, f), 'utf8')))
  .filter((x): x is Finding => x !== null);

test('扫描面没塌:本文件在集合里,src 文件数与评级读者数都过下限', () => {
  // 本文件首次落地时是未跟踪的 —— 它在集合里,说明扫描面含「新加未 add 的文件」(纪律 ②ᶻ″)
  assert.ok(SCAN_SET.includes(SELF), `扫描集合里没有 ${SELF}:repoFiles 漏了未跟踪文件`);
  assert.ok(SRC_FILES.length >= 900, `只扫到 ${SRC_FILES.length} 个 src 文件,扫描面塌了`);
  assert.ok(FINDINGS.length >= 11, `只扫到 ${FINDINGS.length} 个评级读者(改前 11 个),扫描或判定塌了`);
  for (const must of ['src/lib/adminUserList.ts', 'src/lib/scheduler.ts', 'src/app/admin/users/UsersManager.tsx']) {
    assert.ok(FINDINGS.some((f) => f.file === must), `代表性读者 ${must} 没被扫出来`);
  }
});

test('评级数据的读者只许是登记过的文件,且都不在资金 / 圈人路径上', () => {
  const v = judge(FINDINGS, READERS, FORBIDDEN_PATH_WORDS);
  assert.deepEqual(v, [], `\n${v.join('\n')}`);
});

// ─────────────────────── 测量工具本身(构造的 fixture) ───────────────────────

test('工具:从登记表拿掉一个真实读者 → 红并点名它', () => {
  const reg = READERS.filter((r) => r.file !== 'src/lib/adminUserList.ts');
  const v = judge(FINDINGS, reg, FORBIDDEN_PATH_WORDS);
  assert.ok(v.some((m) => m.startsWith('未登记的评级读者:src/lib/adminUserList.ts')), v.join('\n'));
});

test('工具:资金 / 圈人路径读评级 → 红;登记进表 → 仍红并点名路径词', () => {
  const fake = scanSource('src/lib/promoFake.ts',
    `import { prisma } from './db';\nexport async function eligible(userId: string) {\n`
    + `  const s = await prisma.user.findUnique({ where: { id: userId }, select: { customerScore: { select: { effectiveTier: true } } } });\n`
    + `  return s?.customerScore?.effectiveTier === 'L4';\n}\n`);
  assert.ok(fake, 'fixture 没被认成读者');
  const unreg = judge([...FINDINGS, fake], READERS, FORBIDDEN_PATH_WORDS);
  assert.ok(unreg.some((m) => m.startsWith('未登记的评级读者:src/lib/promoFake.ts') && m.includes('「promo」')), unreg.join('\n'));
  const reg = [...READERS, { file: 'src/lib/promoFake.ts', why: '假装有理由:营销圈人要按客户等级发', channels: ['model', 'field'] as Channel[] }];
  const still = judge([...FINDINGS, fake], reg, FORBIDDEN_PATH_WORDS);
  assert.ok(still.some((m) => m.startsWith('src/lib/promoFake.ts 位于资金 / 圈人路径(路径含「promo」)')), still.join('\n'));
});

test('工具:每一种读取方式都认得出', () => {
  const cases: Array<[string, string, Channel]> = [
    ['静态 import', `import { TIER_LABEL } from '@/lib/scoringSpec';`, 'import'],
    ['type import', `import type { Tier } from './scoringSpec';`, 'import'],
    ['re-export', `export { refreshScores } from '../lib/scoringEngine';`, 'import'],
    ['动态 import', `const m = await import('./scoringView');`, 'import'],
    ['Prisma 访问器', `await tx.userScore.findMany({});`, 'model'],
    ['历史表访问器', `await prisma.userScoreHistory.count();`, 'model'],
    ['关系名', `where: { customerScore: { is: null } }`, 'model'],
    ['Prisma 类型', `import type { UserScore } from '@prisma/client';`, 'model'],
    ['字段', `const t = row.candidateTier;`, 'field'],
    ['字符串键', `const k = 'effectiveTier';`, 'field'],
    ['裸 SQL', 'await prisma.$queryRaw`SELECT "effTier" FROM "UserScore" WHERE 1=1`;', 'rawSql'],
    ['裸 SQL 带插值', 'await prisma.$queryRaw`SELECT 1 FROM x JOIN "UserScoreHistory" h ON h.id = ${id}`;', 'rawSql'],
  ];
  for (const [label, src, ch] of cases) {
    const f = scanSource('src/lib/x.ts', `${src}\n`);
    assert.ok(f?.channels.has(ch), `${label} 没认出来(期望 ${ch}):${src}`);
  }
});

test('工具:注释、近名、捕获排除表不算读者', () => {
  const quiet: Array<[string, string]> = [
    ['行注释', `// 这里曾读 prisma.userScore 的 effectiveTier,import from './scoringView'\nexport const a = 1;`],
    ['块注释', `/* await prisma.userScore.findMany(); "UserScore" */\nexport const a = 1;`],
    ['JSX 注释', `export const C = () => <div>{/* effectiveTier */}</div>;`],
    ['以 scoring 结尾的别的模块', `import { x } from './riskScoring';`],
    ['近名标识符', `const effectiveTierLabel = 1; const userScores = [];`],
    ['风控规则里的 scoring 属性', `patch('scoring', { highThreshold: 60 }); rules.scoring.forceReviewHighRisk;`],
    ['捕获排除表的单引号表名', `export const EXCLUDED = ['UserScore', 'UserScoreHistory'];`],
  ];
  for (const [label, src] of quiet) {
    const f = scanSource(label === 'JSX 注释' ? 'src/app/x.tsx' : 'src/lib/x.ts', src);
    assert.equal(f, null, `${label} 被误认成读者:${f ? [...f.hits].join('、') : ''}`);
  }
});

test('工具:登记读者越出登记的读取方式 / 名字 → 红', () => {
  const sched = scanSource('src/lib/scheduler.ts',
    `import { refreshScoresAll, reviewScoresAll, scoringOverview } from './scoringEngine';\n`
    + `export const j = async () => (await prisma.userScore.findFirst())?.effectiveTier;\n`);
  assert.ok(sched);
  const v = judge([sched], READERS.filter((r) => r.file === 'src/lib/scheduler.ts'), FORBIDDEN_PATH_WORDS);
  assert.ok(v.some((m) => m.startsWith('src/lib/scheduler.ts 用了登记之外的读取方式')), v.join('\n'));
  assert.ok(v.some((m) => m.includes('import 了登记之外的名字 scoringOverview')), v.join('\n'));
});

test('工具:登记表陈旧 / 重复 / 理由空 → 红', () => {
  const reg: Reader[] = [
    { file: 'src/lib/gone.ts', why: '这个文件早就不读评级了', channels: ['import'] },
    { file: 'src/lib/a.ts', why: '随便', channels: ['import'] },
    { file: 'src/lib/a.ts', why: '随便写的第二条重复登记', channels: ['import', 'model'] },
  ];
  const a = scanSource('src/lib/a.ts', `import { x } from './scoringSpec';`)!;
  const v = judge([a], reg, FORBIDDEN_PATH_WORDS);
  assert.ok(v.some((m) => m.startsWith('登记表陈旧:src/lib/gone.ts')), v.join('\n'));
  assert.ok(v.some((m) => m.startsWith('登记表重复:src/lib/a.ts')), v.join('\n'));
  assert.ok(v.some((m) => m.startsWith('登记表 src/lib/a.ts 的理由太短')), v.join('\n'));
  // 后一条登记(import + model)覆盖前一条;a.ts 实际只 import → model 是宽登记
  assert.ok(v.some((m) => m.startsWith('登记表陈旧:src/lib/a.ts 登记了 model 但实际没用到')), v.join('\n'));
});

test('工具:禁止词表里每个词都真的在拦(逐词构造一条登记)', () => {
  for (const w of FORBIDDEN_PATH_WORDS) {
    const file = `src/lib/${w}Fake.ts`;
    const f = scanSource(file, `import { x } from './scoringSpec';`)!;
    const v = judge([f], [{ file, why: '构造的登记,理由写够十个字', channels: ['import'] }], FORBIDDEN_PATH_WORDS);
    assert.ok(v.some((m) => m.includes(`路径含「${w}」`)), `禁止词「${w}」没拦住:${v.join('\n')}`);
  }
  // 当前登记的读者一个都不命中禁止词(否则上面那条真仓库断言会红;这里单独点名更好查)
  for (const r of READERS) assert.equal(forbiddenWordOf(r.file, FORBIDDEN_PATH_WORDS), undefined, r.file);
});
