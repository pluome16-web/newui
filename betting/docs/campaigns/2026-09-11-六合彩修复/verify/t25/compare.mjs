// 读两份探针输出(raw/<标签>.txt 里那行 `RESULT <json>`),打印 4 处的摘要,并逐项比较。
// 用法:node compare.mjs <基准标签> <对照标签> [--expect-same | --expect-diff]
//   --expect-same:4 处任一处不同 → 退出码 1(修前 vs 修后)
//   --expect-diff:4 处任一处**相同** → 退出码 1(证明夹具能区分:翻转撤单 / 作废后每一处都必须变)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const dir = fileURLToPath(new URL('./raw/', import.meta.url));
const load = (label) => {
  const line = readFileSync(`${dir}${label}.txt`, 'utf8').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`raw/${label}.txt 里没有 RESULT 行 —— 那一轮探针没跑完`);
  return JSON.parse(line.slice('RESULT '.length));
};
const [a, b, mode] = process.argv.slice(2);
const A = load(a);
const B = load(b);

const brief3 = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, {
  total: v.totalStakeCents, worst7: v.heat?.find((h) => h.special === 7)?.netCents,
  options: (v.options ?? []).map((o) => `${o.play}/${o.option}=${o.stakeCents}`).join(' '),
}]));
const SITES = [
  ['site1', '① 单选项上限累计(两笔探针的结果)', (x) => x],
  ['site2', '② finalizeDraw 回写期次', (x) => x],
  ['site3', '③ drawExposure 敞口看板(摘要;比较用完整返回)', brief3],
  ['site4', '④ GET /api/admin/lottery 期次列表', (x) => x],
];

let bad = 0;
for (const [key, title, brief] of SITES) {
  const same = isDeepStrictEqual(A[key], B[key]);
  const verdict = same ? '相同' : '不同';
  const wrong = (mode === '--expect-same' && !same) || (mode === '--expect-diff' && same);
  if (wrong) bad++;
  console.log(`\n${wrong ? '✗' : '✓'} ${title}:${a} vs ${b} → ${verdict}`);
  console.log(`  ${a}: ${JSON.stringify(brief(A[key]))}`);
  if (!same) console.log(`  ${b}: ${JSON.stringify(brief(B[key]))}`);
}
console.log(`\n${bad === 0 ? '全部符合预期' : `${bad} 处不符合预期`}(${mode ?? '只打印'})`);
process.exit(bad === 0 ? 0 : 1);
