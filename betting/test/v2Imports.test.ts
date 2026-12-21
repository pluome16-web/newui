import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// /v2 新玩家前端不许引 antd(战役「新玩家前端 /v2 接入」T01b;PRD §0)。
//
// antd 是后台的组件库。玩家端 /v2 照搬设计稿的模板与样式,引进 antd 会带进它的全局样式与
// 体积(玩家端首屏),而且两套组件的外观会在同一页里打架。范围:`src/app/v2/**` 与
// `src/components/v2/**`;`antd` 本体、`antd/…` 子路径、`@ant-design/*` 全部不许。
// 扫描面走 `scanFiles.ts`(含未跟踪文件,纪律 ②ᶻ″),并断言本单代表性新文件在集合里。

const FORBIDDEN = /^(?:antd(?:\/|$)|@ant-design\/)/;

/** 取出一段源码里全部模块说明符:静态 import / export from / 裸 import / 动态 import() / require()。 */
export function moduleSpecifiers(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const out: string[] = [];
  const res = [
    /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
    /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  ];
  for (const re of res) for (const m of code.matchAll(re)) out.push(m[1]);
  return out;
}

export function antdImports(file: string, src: string): string[] {
  return moduleSpecifiers(src).filter((s) => FORBIDDEN.test(s)).map((s) => `${file}: ${s}`);
}

test('判定层:各种写法引 antd / @ant-design 都红', () => {
  const cases: Array<[string, string]> = [
    ["import { Button } from 'antd';", 'antd'],
    ['import Button from "antd/es/button";', 'antd/es/button'],
    ["import { SmileOutlined } from '@ant-design/icons';", '@ant-design/icons'],
    ["import {\n  Modal,\n  Form,\n} from 'antd';", 'antd'],
    ["export { Table } from 'antd';", 'antd'],
    ["import 'antd/dist/reset.css';", 'antd/dist/reset.css'],
    ["const A = await import('antd');", 'antd'],
    ["const B = require('@ant-design/pro-components');", '@ant-design/pro-components'],
    ["import type { ButtonProps } from 'antd';", 'antd'],
  ];
  for (const [src, spec] of cases) assert.deepEqual(antdImports('f.tsx', src), [`f.tsx: ${spec}`], src);
});

test('判定层:不是 antd 的不误伤(相似名字 / 注释 / 字符串里提到)', () => {
  const src = [
    "import x from 'antd-mobile-like';",
    "import y from '@/components/antd';",
    "import z from './antd';",
    "// import { Button } from 'antd';",
    "/* import 'antd' */",
    "const s = 'antd';",
  ].join('\n');
  assert.deepEqual(antdImports('f.tsx', src), []);
});

const files = repoFiles(/^src\/(?:app\/v2|components\/v2)\/.*\.(?:[cm]?[jt]sx?)$/);

test('扫描面:src/app/v2/** 与 src/components/v2/** 含本单代表性新文件', () => {
  assert.ok(files.length >= 1, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/components/v2/shell/V2Shell.tsx'), '外壳组件不在扫描面里 —— 守卫没扫到要守的那个文件');
});

test('src/app/v2/** 与 src/components/v2/** 不许 import antd / @ant-design/*', () => {
  const bad = files.flatMap((f) => antdImports(f, readFileSync(f, 'utf8')));
  assert.deepEqual(bad, [], `/v2 里引了后台组件库:\n${bad.join('\n')}`);
});
