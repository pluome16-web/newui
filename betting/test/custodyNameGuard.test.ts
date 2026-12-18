import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { findOldCustodyName } from './custodyNameGuardScan';

// T31 · 「加密托管」旧名守卫。菜单与页面标题 2026-07-31 起已经叫「资金托管」,
// 但文案 / 注释里还留着 9 处「加密托管」——其中偿付说明、对账页说明、提现放行拒绝
// 文案是运营直接看到的。改完之后 `src/` 下一处都不许再出现。

const ROOT = join(__dirname, '..');

test('fixture:构造片段里放一处「加密托管」必须命中,并点名是哪一行', () => {
  const bad = `系统配置 → 加密托管 → 对应家族粘贴保存。`;
  const hits = findOldCustodyName(bad);
  assert.equal(hits.length, 1, `应该命中一次,实际:${JSON.stringify(hits)}`);
  assert.equal(hits[0].line, 1);
  assert.match(hits[0].text, /加密托管/);
});

test('fixture:同一片段换成「资金托管」(新名)必须不命中', () => {
  const good = `系统配置 → 资金托管 → 对应家族粘贴保存。`;
  assert.deepEqual(findOldCustodyName(good), []);
});

test('fixture:构造的反例(多行 / 不同上下文)同样必须逐行命中', () => {
  const bad = [
    '// 与后台「加密托管」里的网络清单同源;补记只对已实现的链开放。',
    '登记方法见后台「加密托管」;自动出款的签名器连上来会自报热钱包地址',
  ].join('\n');
  const hits = findOldCustodyName(bad);
  assert.equal(hits.length, 2, `两行都应该命中,实际:${JSON.stringify(hits)}`);
  assert.deepEqual(hits.map((h) => h.line), [1, 2]);
});

test('真实文件:src/ 下搜不到「加密托管」(改前会在 5 个文件 9 处命中)', () => {
  const files = repoFiles(/^src\//);
  // 前置断言:扫不到目标必须红,而不是「零违规」式空转过关(守卫空转是本项目老陷阱)。
  assert.ok(files.length >= 500, `只扫到 ${files.length} 个 src 文件 —— 扫描面可能塌了,git ls-files 多半没跑通`);
  for (const known of [
    'src/app/admin/deployment-guide/DeploymentGuideClient.tsx',
    'src/app/admin/deposits/ManualCreditModal.tsx',
    'src/app/api/admin/reconciliation/overview/route.ts',
    'src/lib/withdrawals.ts',
    'src/lib/solvencySpec.ts',
  ]) {
    assert.ok(files.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了`);
  }

  const bad: string[] = [];
  for (const f of files) {
    let text: string;
    try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
    if (!text.includes('加密托管')) continue;
    for (const hit of findOldCustodyName(text)) bad.push(`${f}:${hit.line}  ${hit.text.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], `src/ 下仍有旧名「加密托管」,应改成「资金托管」:\n${bad.join('\n')}`);
});
