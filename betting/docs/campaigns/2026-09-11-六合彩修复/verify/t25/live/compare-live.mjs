// 实机测量的修前 / 修后逐项比较:同目录下每一份 pre-*.json 找同名 post-*.json,深比较。
// 比的是列宽(表头逐列像素)、scroll.x(表格样式宽 / 容器宽 / 有无横滚)、行高、单元格文字、统计卡与热力格。
// 用法:node compare-live.mjs  —— 任一对不同或缺 post 文件 → 退出码 1。
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const dir = fileURLToPath(new URL('./', import.meta.url));
let bad = 0;
for (const f of readdirSync(dir).filter((n) => n.startsWith('pre-') && n.endsWith('.json')).sort()) {
  const post = f.replace(/^pre-/, 'post-');
  if (!existsSync(dir + post)) { console.log(`✗ ${f}:没有对应的 ${post}`); bad++; continue; }
  const same = isDeepStrictEqual(JSON.parse(readFileSync(dir + f, 'utf8')), JSON.parse(readFileSync(dir + post, 'utf8')));
  if (!same) bad++;
  console.log(`${same ? '✓' : '✗'} ${f.replace(/^pre-|\.json$/g, '')}:修前 vs 修后 ${same ? '逐项相同' : '不同'}`);
}
console.log(bad === 0 ? '全部逐项相同' : `${bad} 对不同`);
process.exit(bad === 0 ? 0 : 1);
