import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

/**
 * 常驻上下文的体量守卫(2026-09-21,token 用量优化批 1;方案 `docs/inventory/audit-2026-09-21-token用量与优化方案.md`)。
 *
 * ── 防什么形态 ──────────────────────────────────────
 * `.claude/rules/*.md` 没写 `paths:` 头就是**每个会话、每个子代理启动时整份加载**。
 * 这些文件 7 周涨了约 4 倍(`change-discipline` 17KB → 75KB),开场基线中位 13.7 万 token,
 * 占全部缓存读取的约三成;而 `CLAUDE.md` 的「200 行上限」被长行绕过(行数守住了、字节数涨了 60%)。
 * 体量没有任何一处真的在约束,所以只增不减。
 *
 * ── 这条守卫钉什么(不钉体积数字:预算等批 2 瘦身完成后由 PO 定)──────────
 * ① 每份规则文件必须落在三种去向之一:带 `paths:` 头(读到匹配文件才加载)· 被 `.claude/settings.json`
 *    的 `claudeMdExcludes` 排除(C 档显式 Read)· 登记在下面的 `ALWAYS_LOADED`(写明理由)。
 *    **新加一份规则文件而不表态 = 红** —— 那正是「悄悄又多背一份」的形态;
 * ② 四份领域规则必须带 `paths:`(逐份钉,不合并成「至少一份」);
 * ③ 每条 `paths:` 都至少匹配仓库里的一个文件(拼错目录名 = 该规则静默不再加载,零报错);
 * ④ **反方向**:玩家端 / 后台的每个文件都必须被某份设计规则的 `paths:` 覆盖 ——
 *    新建一个目录忘了登记,那个目录里的页面就读不到设计规则,而且不会有任何报错;
 * ⑤ `CLAUDE.md` 的 200 行上限(它自己写的那句,此前没有守卫)与「压缩指令」一节不许被静默删掉;
 * ⑥ 自动压缩窗口的配置不许被静默删掉。
 *
 * ── 接受的盲区 ──────────────────────────────────────
 * 下面的 glob 匹配器是本文件自己写的,**不是 Claude Code 的**。它只能证明「按常规 glob 语义,
 * 这些写法覆盖得了这些文件」,证明不了当前版本的加载器真的这么解释。路由分组目录名带括号
 * (`(member)`),括号在 glob 里可能被当成分组语法,所以规则里用 `?` 通配它 —— 这一点靠
 * 「新开一个会话看首轮上下文有没有降下来」实测(`docs/inventory/audit-2026-09-21-token用量-统计脚本.py`),
 * 不靠本守卫。
 *
 * ── 什么条件下可退休(按 `CLAUDE.md`「守卫退休条款」)──────────────
 * ① 规则文件都搬出了 `.claude/rules/`;② Claude Code 自己提供了等价的体量约束。
 * 「很久没红过」不是退休理由。
 */

const ROOT = join(__dirname, '..');
const RULES_DIR = join(ROOT, '.claude/rules');

/** 没写 `paths:`、也没被排除,却有意每个会话都整份加载的规则文件。写一条 = 明知地背着它,理由必填。 */
const ALWAYS_LOADED: Record<string, string> = {};

const DOMAIN_RULES = ['admin-design', 'frontend-aurora', 'money-and-ledger', 'multi-tenant-isolation'] as const;

function ruleNames(): string[] {
  return readdirSync(RULES_DIR).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).sort();
}

/** 取规则文件头部 frontmatter 里的 `paths:` 列表;没有 frontmatter 或没有 `paths:` 返回 null。 */
function pathsOf(name: string): string[] | null {
  const src = readFileSync(join(RULES_DIR, `${name}.md`), 'utf8');
  if (!src.startsWith('---\n')) return null;
  const end = src.indexOf('\n---\n', 4);
  if (end < 0) return null;
  const lines = src.slice(4, end).split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (lines[0]?.trim() !== 'paths:') return null;
  const out: string[] = [];
  for (const l of lines.slice(1)) {
    const m = /^\s*-\s*"([^"]+)"\s*$/.exec(l);
    assert.ok(m, `${name}.md 的 paths 项写法不对(要 - "glob"):${l}`);
    out.push(m![1]);
  }
  return out;
}

function globToRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8')) as {
  claudeMdExcludes?: string[];
  env?: Record<string, string>;
};

function excluded(name: string): boolean {
  return (settings.claudeMdExcludes ?? []).some((p) => p.endsWith(`.claude/rules/${name}.md`));
}

const allFiles = repoFiles(/./);
const matchesAny = (globs: string[], file: string) => globs.some((g) => globToRe(g).test(file));

test('前置:规则目录里确实扫到了那五份文件(防扫描面塌了空转)', () => {
  const names = ruleNames();
  for (const n of [...DOMAIN_RULES, 'change-discipline']) assert.ok(names.includes(n), `没扫到 ${n}.md`);
  assert.ok(allFiles.some((f) => f.startsWith('src/app/')) && allFiles.length > 200, '仓库文件清单塌了');
});

for (const name of ruleNames()) {
  test(`规则文件必须表态去向 · ${name}`, () => {
    const hasPaths = (pathsOf(name) ?? []).length > 0;
    const ok = hasPaths || excluded(name) || name in ALWAYS_LOADED;
    assert.ok(ok, `.claude/rules/${name}.md 既没写 paths: 头、也没被 claudeMdExcludes 排除、也没登记进 ALWAYS_LOADED —— ` +
      '它会在每个会话与子代理启动时整份加载。请选一个去向(方案:docs/inventory/audit-2026-09-21-token用量与优化方案.md)。');
    if (name in ALWAYS_LOADED) assert.ok(ALWAYS_LOADED[name].trim().length >= 10, `${name} 的常驻理由要写清楚`);
  });
}

for (const name of DOMAIN_RULES) {
  test(`四份领域规则必须带 paths · ${name}`, () => {
    const p = pathsOf(name);
    assert.ok(p && p.length > 0, `.claude/rules/${name}.md 头部要有 paths: 列表(读到匹配文件才加载)`);
  });
}

test('change-discipline 被排除出自动加载(C 档显式 Read)', () => {
  assert.ok(excluded('change-discipline'), '.claude/settings.json 的 claudeMdExcludes 要点名 .claude/rules/change-discipline.md');
  const claude = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /C 档动手前过一遍 `\.claude\/rules\/change-discipline\.md`\*\*\(该文件已不自动加载,要显式 Read\)/,
    'CLAUDE.md 的 C 档那句要写明「已不自动加载,要显式 Read」—— 否则 C 档执行会话不知道要自己去读');
});

for (const name of DOMAIN_RULES) {
  for (const g of pathsOf(name) ?? []) {
    test(`paths 每条都能匹配到仓库文件 · ${name} · ${g}`, () => {
      const re = globToRe(g);
      assert.ok(allFiles.some((f) => re.test(f)), `${name}.md 的 paths 项 ${g} 一个仓库文件都匹配不到(拼错 / 目录已改名?)—— 规则会静默不再加载`);
    });
  }
}

test('反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)', () => {
  const g = pathsOf('frontend-aurora') ?? [];
  const uncovered = allFiles.filter((f) =>
    /^src\/app\/.+\.(tsx|css)$/.test(f) && !/^src\/app\/(admin|platform|api)\//.test(f) && !matchesAny(g, f));
  assert.deepEqual(uncovered.slice(0, 8), [], `这些玩家端文件读不到 frontend-aurora 规则,请把所在目录加进它的 paths:(共 ${uncovered.length} 个)`);
});

test('反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖', () => {
  const g = [...(pathsOf('frontend-aurora') ?? []), ...(pathsOf('admin-design') ?? [])];
  const uncovered = allFiles.filter((f) => /^src\/components\//.test(f) && /\.(tsx|ts|css)$/.test(f) && !matchesAny(g, f));
  assert.deepEqual(uncovered.slice(0, 8), [], `这些组件文件读不到任何设计规则,请把所在目录加进对应规则的 paths:(共 ${uncovered.length} 个)`);
});

test('反方向:后台页文件都被 admin-design 覆盖', () => {
  const g = pathsOf('admin-design') ?? [];
  const uncovered = allFiles.filter((f) => /^src\/app\/(admin|platform)\/.+\.tsx$/.test(f) && !matchesAny(g, f));
  assert.deepEqual(uncovered.slice(0, 8), [], `这些后台页读不到 admin-design 规则(共 ${uncovered.length} 个)`);
});

test('CLAUDE.md 不超过它自己写的 200 行上限', () => {
  const lines = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8').split('\n');
  const n = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  assert.ok(n <= 200, `CLAUDE.md 现在 ${n} 行,超过它自己写的 200 行上限 —— 先压缩叙述(不许删决策),别提上限`);
});

test('CLAUDE.md 保留「Compact Instructions」一节(压缩时保留什么)', () => {
  const claude = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /^## Compact Instructions$/m);
  const i = claude.indexOf('## Compact Instructions');
  const body = claude.slice(i, claude.indexOf('\n## ', i + 5));
  for (const must of ['plan.md', '在跑的子代理', '未提交清单']) assert.ok(body.includes(must), `压缩指令里要写明保留「${must}」`);
});

test('自动压缩窗口已配置且在合法范围内', () => {
  const v = Number(settings.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  assert.ok(Number.isInteger(v) && v >= 100_000 && v <= 1_000_000,
    '.claude/settings.json 的 env.CLAUDE_CODE_AUTO_COMPACT_WINDOW 要在 100000–1000000 之间(方案 S4:先 500000)');
});
