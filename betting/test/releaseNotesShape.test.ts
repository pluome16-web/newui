import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { SHAPES, CLEAN_ENV, gitIn, makeScratch, makeShapeRepo, writeProject, type ShapeRepo } from './repoShapeFixture';

// 发布说明生成器(`scripts/release-notes.mjs`)在两种仓库形状下的端到端守卫 —— 战役 new-ui-v2 T00d(L-213 / L-217 同形)。
//
// 防的形态:生成器把 `git diff --name-only` 的输出(相对 **git 根**,`betting/prisma/schema.prisma`)当成项目相对路径,
// 并往 `git show <rev>:<路径>` 里喂项目相对路径(少了 `betting/` 前缀,取不到)。改前在子目录形状下实测
// (物证 `.tmp-T00d/before-sub.log`,不入库):
//   · 改了 schema 的区间,「动数据库」写「否 · `prisma/` 无改动」—— 运维照它发布会漏掉看 db push 那一步;
//   · 依赖一个没动的区间,「装依赖」也写「是」(两个版本的 package.json 都取不到,按「取不到就当变了」);
//   · `.env.example` 里只改了值的旧键 `FOO` 被列成「新增必填」(基线取不到,全部当新增)。
// 项目在根的对照仓同一组区间三栏全对。所以这里每种形状各断两条(改了 · 没改),再断一条两种形状逐字相同。
// 生成器的文书措辞由 `test/deployPipeline.test.ts` 钉着,这里只读三栏的结论,不钉措辞。

const SCRATCH = makeScratch('release-notes-shape');
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
const SCRIPTS = ['release-notes.mjs', 'release-notes-env.mjs', 'release-notes-ops.mjs', 'release-notes-rollback.mjs', 'repo-shape.mjs'];

const pkg = (deps: Record<string, string>) => `${JSON.stringify({ name: 'x', dependencies: deps, scripts: {} }, null, 2)}\n`;
const ROWS = { 动数据库: '| **动数据库** |', 装依赖: '| 装依赖 |', 改环境变量: '| **改环境变量** |' } as const;
type Col = keyof typeof ROWS;
type Notes = Record<Col, { yn: string; detail: string }> & { 清单: string[] };

/** 跑生成器,取 §1 表里三栏的「本次」与「你要做什么」两格。 */
function generate(repo: ShapeRepo, from: string, to: string): Notes {
  const r = spawnSync(process.execPath, [join(repo.proj, 'scripts', 'release-notes.mjs'), '--from', from, '--to', to],
    { cwd: repo.proj, encoding: 'utf8', env: CLEAN_ENV });
  assert.equal(r.status, 0, `生成器退出码 ${r.status}:${r.stdout}${r.stderr}`);
  const out = /已生成:(\S+)/.exec(r.stdout)?.[1];
  assert.ok(out, `生成器没报输出文件:${r.stdout}`);
  const md = readFileSync(join(repo.proj, out), 'utf8');
  const notes = {} as Notes;
  for (const [col, head] of Object.entries(ROWS) as [Col, string][]) {
    const line = md.split('\n').find((l) => l.startsWith(head));
    assert.ok(line, `发布说明里找不到「${col}」那一行 —— 守卫在空转`);
    const cells = line.split(' | ');
    notes[col] = { yn: cells[1], detail: cells.slice(2).join(' | ') };
  }
  // §6「本次改动清单」的文件数与分布:不是三栏之一,但它按同一份 `files` 算,两种形状也得一致。
  notes.清单 = md.split('\n').filter((l) => /^- (提交 \d+ 个 · 文件|分布:)/.test(l));
  assert.equal(notes.清单.length, 2, '§6 的文件数 / 分布两行找不到 —— 守卫在空转');
  return notes;
}

/**
 * 一种形状一个仓库,三个提交:
 *   A 起点;B 改 schema + 加一个依赖 + `.env.example` 里 FOO 改值、新增 BAR;
 *   C 只改 src、新增一份中文名文档(三者都不动;中文名防 git 给路径加引号后被当成项目外路径丢掉)。
 */
function build(sub: boolean): { changed: Notes; unchanged: Notes } {
  const repo = makeShapeRepo(SCRATCH, sub ? 'sub' : 'root', sub, SCRIPTS, {
    'src/lib/a.ts': 'export const a = 1;\n',
    'package.json': pkg({ a: '1.0.0' }),
    '.env.example': 'FOO=1\n',
    'prisma/schema.prisma': 'model A {\n  id Int @id\n}\n',
  });
  const A = gitIn(repo.top, 'rev-parse', 'HEAD');
  writeProject(repo.proj, {
    'prisma/schema.prisma': 'model A {\n  id Int @id\n  n  Int?\n}\n',
    'package.json': pkg({ a: '1.0.0', b: '2.0.0' }),
    '.env.example': 'FOO=2\nBAR=\n',
  });
  gitIn(repo.top, 'add', '-A');
  gitIn(repo.top, 'commit', '-q', '-m', 'B');
  const B = gitIn(repo.top, 'rev-parse', 'HEAD');
  writeProject(repo.proj, { 'src/lib/a.ts': 'export const a = 2;\n', 'docs/任务卡.md': '# 卡\n' });
  gitIn(repo.top, 'add', '-A');
  gitIn(repo.top, 'commit', '-q', '-m', 'C');
  const C = gitIn(repo.top, 'rev-parse', 'HEAD');
  return { changed: generate(repo, A, B), unchanged: generate(repo, B, C) };
}

const results = new Map<boolean, { changed: Notes; unchanged: Notes }>();
const resultOf = (sub: boolean) => {
  if (!results.has(sub)) results.set(sub, build(sub));
  return results.get(sub)!;
};

for (const [label, sub] of SHAPES) {
  test(`发布说明 · ${label}:改了 schema / 依赖 / .env.example 的区间 → 三栏都报,且与改了什么对得上`, () => {
    const { changed } = resultOf(sub);
    assert.equal(changed.动数据库.yn, '**是**', `${label}「动数据库」写成了 ${changed.动数据库.yn} —— 改了 schema 却没认出来:${changed.动数据库.detail}`);
    assert.match(changed.动数据库.detail, /`prisma\/schema\.prisma`/, `${label}「动数据库」没列出 prisma/schema.prisma`);
    assert.equal(changed.装依赖.yn, '**是**', `${label}「装依赖」写成了 ${changed.装依赖.yn} —— 加了依赖 b 却没认出来`);
    assert.equal(changed.改环境变量.yn, '**是**', `${label}「改环境变量」写成了 ${changed.改环境变量.yn} —— 新增了 BAR 却没认出来`);
    assert.match(changed.改环境变量.detail, /新增必填[^:]*:`BAR`。/,
      `${label}「改环境变量」的新增必填不是恰好 BAR(FOO 只改了值、在起点版本已存在,不算新增;列出它 = 基线没取到):${changed.改环境变量.detail}`);
  });

  test(`发布说明 · ${label}:schema / 依赖 / .env.example 都没动的区间 → 三栏都不报`, () => {
    const { unchanged } = resultOf(sub);
    assert.equal(unchanged.动数据库.yn, '否', `${label}「动数据库」误报:${unchanged.动数据库.detail}`);
    assert.equal(unchanged.装依赖.yn, '否',
      `${label}「装依赖」误报 —— 依赖没变却写了「是」,多半是两个版本的 package.json 都没取到(<rev>:<路径> 少了前缀):${unchanged.装依赖.detail}`);
    assert.equal(unchanged.改环境变量.yn, '否', `${label}「改环境变量」误报:${unchanged.改环境变量.detail}`);
    assert.deepEqual(unchanged.清单, ['- 提交 1 个 · 文件 2 个', '- 分布:业务逻辑 1 · 文档 1'],
      `${label} §6 文件数 / 分布不对(中文名文档 docs/任务卡.md 没算进去 = 路径被 git 加了引号、去前缀时被丢):${unchanged.清单.join(' / ')}`);
  });
}

test('发布说明 · 两种形状同一组区间的三栏逐字相同', () => {
  assert.deepEqual(resultOf(true), resultOf(false), '子目录形状与根形状的三栏结论不一致');
});
