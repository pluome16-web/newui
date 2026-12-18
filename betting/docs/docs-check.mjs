#!/usr/bin/env node
// 文档防漂护栏。把「可从代码推导的事实」(模型/枚举/路由/lib 计数与清单)做成
// 自动生成块,消灭手抄导致的偏移。两种模式:
//   node docs/docs-check.mjs --write   # 重生成各文档里的 AUTO 块(prebuild 调用)
//   node docs/docs-check.mjs           # 校验:若 AUTO 块与代码不一致则退出非 0(hook/CI 用)
// AUTO 块用 <!-- AUTO:inventory:start --> / <!-- AUTO:inventory:end --> 包裹。
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const START = '<!-- AUTO:inventory:start -->';
const END = '<!-- AUTO:inventory:end -->';

function walk(dir, filter, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, filter, out);
    else if (filter(p)) out.push(p);
  }
  return out;
}

// ---- derive facts from code ----
const schema = readFileSync(join(ROOT, 'prisma/schema.prisma'), 'utf8');
const models = [...schema.matchAll(/^model\s+(\w+)\s/gm)].map((m) => m[1]).sort();
const enums = [...schema.matchAll(/^enum\s+(\w+)\s/gm)].map((m) => m[1]).sort();
const routes = walk(join(ROOT, 'src/app/api'), (p) => p.endsWith('route.ts'));
const libFiles = readdirSync(join(ROOT, 'src/lib'))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
  .sort();
const integrations = walk(join(ROOT, 'src/integrations'), (p) => p.endsWith('.ts') && !p.endsWith('.d.ts'))
  .map((p) => relative(join(ROOT, 'src'), p)).sort();

const counts = { models: models.length, enums: enums.length, routes: routes.length, lib: libFiles.length };

// ---- generated block bodies (per doc) ----
const stamp = '> 本块由 `docs/docs-check.mjs` 自动生成(prebuild 重生成),**请勿手改**;改了 schema/新增 lib 后运行 `npm run docs:sync`。';

function dataModelBlock() {
  return [
    START, stamp, '',
    `**规模**:${counts.models} 模型 · ${counts.enums} 枚举(源:\`prisma/schema.prisma\`)。`, '',
    `**模型清单**:${models.join('、')}`, '',
    `**枚举清单**:${enums.join('、')}`,
    END,
  ].join('\n');
}
function modulesBlock() {
  return [
    START, stamp, '',
    `**规模**:${counts.models} 模型 · ${counts.enums} 枚举 · ${counts.routes} API 路由(\`route.ts\`)· ${counts.lib} 个 \`src/lib\` 服务 · ${integrations.length} 个三方适配文件。`, '',
    `**\`src/lib\` 服务文件**:${libFiles.join('、')}`, '',
    `**\`src/integrations\` 文件**:${integrations.join('、')}`,
    END,
  ].join('\n');
}

const TARGETS = [
  { file: 'docs/data-model.md', block: dataModelBlock() },
  { file: 'docs/modules.md', block: modulesBlock() },
];

const write = process.argv.includes('--write');
let drift = 0;

for (const t of TARGETS) {
  const path = join(ROOT, t.file);
  let text = readFileSync(path, 'utf8');
  const has = text.includes(START) && text.includes(END);
  const current = has ? text.slice(text.indexOf(START), text.indexOf(END) + END.length) : null;

  if (write) {
    if (has) text = text.slice(0, text.indexOf(START)) + t.block + text.slice(text.indexOf(END) + END.length);
    else text = text.replace(/\s*$/, '\n') + '\n' + t.block + '\n';
    if (text !== readFileSync(path, 'utf8')) writeFileSync(path, text);
  } else {
    if (current !== t.block) {
      drift++;
      console.error(`✗ ${t.file}: AUTO 清单块与代码不一致(缺失或过期)。运行 \`npm run docs:sync\` 重生成。`);
    }
  }
}

if (write) {
  console.log(`docs:sync 完成 — ${counts.models} 模型 / ${counts.enums} 枚举 / ${counts.routes} 路由 / ${counts.lib} lib。`);
} else if (drift) {
  console.error(`\n文档漂移:${drift} 处。改了代码需 \`npm run docs:sync\` 并提交生成物。`);
  process.exit(1);
} else {
  console.log(`docs:check 通过 — 清单与代码一致(${counts.models} 模型 / ${counts.routes} 路由 / ${counts.lib} lib)。`);
}
