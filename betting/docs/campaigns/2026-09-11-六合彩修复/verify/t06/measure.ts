// T06 数法:降级登记表条数 + 进页面的文字里带 markdown 的有几句。
// 跑法(仓库根目录):npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t06/measure.ts
//
// 两种原理各数一遍,互相核:
//   ① 真跑:每个谓词喂摘要(test/degradedCorpus.ts),收集产出的句子,数带 ** 或反引号的;
//   ② 字面量:把 cronDegraded.ts 里的中文字面量段切出来,数带 ** 或反引号的,
//      并核「每一段字面量都出现在 ① 的语料里」—— 核不上说明 ① 漏了分支,① 的数不可信。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEGRADED_OF } from '../../../../../src/lib/cronDegraded';
import { corpusOf, sourceFragments, MARKDOWN } from '../../../../../test/degradedCorpus';

const ROOT = join(__dirname, '../../../../..');
const norm = (s: string) => s.replace(/\d[\d,.]*/g, 'N');

const keys = Object.keys(DEGRADED_OF);
console.log(`登记表条数(Object.keys(DEGRADED_OF)):${keys.length}`);

const all: string[] = [];
const mdSentences = new Set<string>();
const mdKeys = new Set<string>();
for (const k of keys) {
  const outs = corpusOf(DEGRADED_OF[k]);
  all.push(...outs);
  const normed = new Set(outs.map(norm));
  const md = [...normed].filter((s) => MARKDOWN.test(s));
  // 按「;」切成句段再去重:同一句带星号的话会出现在多种组合输出里,按整条数会重复计
  for (const s of md) for (const seg of s.split(';')) if (MARKDOWN.test(seg)) { mdSentences.add(`${k} | ${seg}`); mdKeys.add(k); }
  console.log(`  ${k}: 产出 ${outs.length} 条 / 去数字后 ${normed.size} 种${md.length ? ` / 带 markdown ${md.length} 种` : ''}`);
}
console.log(`① 真跑:带 markdown 的句段 ${mdSentences.size} 句,分布在 ${mdKeys.size} 条任务`);
for (const s of mdSentences) console.log(`    ${s}`);

const src = readFileSync(join(ROOT, 'src/lib/cronDegraded.ts'), 'utf8');
const frags = sourceFragments(src);
const missing = frags.filter((f) => !all.some((o) => o.includes(f)));
const mdFrags = frags.filter((f) => MARKDOWN.test(f));
console.log(`② 字面量:中文字面量段 ${frags.length} 段,其中带 markdown ${mdFrags.length} 段`);
for (const f of mdFrags) console.log(`    ${f}`);
console.log(`   枚举器覆盖核对:${frags.length - missing.length}/${frags.length} 段出现在真跑语料里${missing.length ? `,缺:` : ''}`);
for (const f of missing) console.log(`    缺 ${f}`);
