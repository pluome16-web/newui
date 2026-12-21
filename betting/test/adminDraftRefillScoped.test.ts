import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

/**
 * 「保存一块,冲掉同页别的块还没保存的草稿」—— 资金托管页 + 营销预算页(2026-12-21 X10)。
 *
 * ── 缺陷长什么样(X10 修前实机复现,CDP 真实键入)───────────────────────────────
 *  ① 资金托管 `put`:任一分区保存成功后无条件用响应覆盖「启用网络 / 最小充值 / 待归集阈值」三份草稿
 *     (实测:归集阈值改成 4321 不存 → 保存最小充值 → 阈值输入被换回空;最小充值改 9 不存 → 保存阈值 → 换回 7);
 *  ② 资金托管转审批:`notifyTenantSave(…, load)` 整页重读,另外冲掉「打款方式 / 开放提现网络」
 *     (实测:打款方式点成人工、勾一条提现网络都不存 → 调低最小充值转审批 → 两样都被换回);
 *  ③ 营销预算:某一行保存成功后 `await load()` 重建所有行草稿(实测:两行各填 11.00 / 22.00 只存第一行 → 第二行被清空)。
 *
 * ── 修法(守卫钉的就是这几样)──────────────────────────────────────────────────
 *  资金托管:草稿只经 `refillSection(分区, 数据)` 写,一个分区一个 setter;`put` 成功 / 转审批回读
 *  (`refreshSection`)只回填 `own` 那一块;每个有草稿的保存按钮把自己的分区传进 `put`。
 *  营销预算:保存后 `fetchBudgets` 只换表格数据,草稿只回填被保存那一行。
 *  与 T09d / X8 的 `refillWanted` 写法哪一半相同、哪一半刻意不同,写在两个文件的注释里。
 *
 * 结构守卫,按函数体切片(`regionFrom`:锚点丢了直接红,不会切出空串静默变绿)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 去掉注释:注释里会写到 `load` / setter 名(解释为什么不调),不能让它们点红守卫。 */
const code = (s: string) => s
  .replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
  .split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');

const CUSTODY = 'src/app/admin/config/CustodyForm.tsx';
const BUDGET = 'src/app/admin/config/RewardBudgetForm.tsx';

/** 资金托管五个分区:分区名 → [草稿 setter, 页面上的块名, 保存动作, 按钮 tag]。 */
const SECTIONS: Array<[string, string, string, string, string]> = [
  ['chains', 'setEnabled', '充值 · 启用网络', "'已保存启用网络与展示币种', 'chains'", 'chains'],
  ['mindep', 'setMinDep', '充值 · 最小充值金额', "action: 'setMinDeposit', usd: minDep }, '已保存最小充值金额', 'mindep'", 'mindep'],
  ['sweep', 'setSweepAlert', '归集 · 待归集提醒阈值', "action: 'setSweepAlert', usd: sweepAlert }, '已保存待归集提醒阈值', 'sweep-alert'", 'sweep'],
  ['payoutMode', 'setPayoutMode', '提现 · 打款方式', "action: 'setPayoutMode', mode: payoutMode }, '已保存打款方式', 'payoutMode'", 'payoutMode'],
  ['payoutNets', 'setPayoutNets', '提现 · 开放提现的网络', "action: 'setPayoutNetworks', networks: payoutNets }, '已保存开放提现的网络', 'payoutNets'", 'payoutNets'],
];
/** 「用服务端数据写某块草稿」的写法:`setX(json.data…)` / `setX(data…)`。用户 onChange 里的 `setX((s) => …)` / `setX(v …)` 不算。 */
const draftWrite = (setter: string) => new RegExp(`\\b${setter}\\((json\\.data|data)\\b`);

test('① 资金托管 put(任一分区保存的成功路径):不整页重读、不直接写任何分区草稿,只回填 own 那一块', () => {
  const body = code(regionFrom(read(CUSTODY), 'async function put(', 'function familyCard(', 'X10 资金托管页保存壳(put)'));
  assert.ok(!/\bload\b/.test(body),
    '资金托管页 put 的成功路径里出现了 load(整页重读,含当作 notifyTenantSave 的 reload 传进去):保存任一分区会把别的分区没保存的草稿全换回旧值');
  assert.ok(!/setLoading\(/.test(body), '资金托管页 put 里翻了 loading:保存一块,三个 Tab 全换成骨架屏');
  for (const [, setter, label] of SECTIONS) {
    assert.ok(!draftWrite(setter).test(body),
      `资金托管页 put 的成功路径直接用响应写了「${label}」的草稿(${setter}):保存别的分区会把这一块没保存的输入换回旧值`);
  }
  assert.match(body, /if \(own\) refillSection\(own, json\.data\);/, '资金托管页 put 成功后不再回填被保存的那一块 —— 保存后那一块不回显服务端规范化的值');
  assert.match(body, /notifyTenantSave\(json\.data, okMsg, \(\) => \{ void refreshSection\(own\); \}, message\);/,
    '资金托管页转审批后的回读不是 refreshSection(own) —— 转审批会把别的分区没保存的草稿换回旧值');
});

test('② 资金托管转审批回读(refreshSection):静默、只回填被保存那一块', () => {
  const body = code(regionFrom(read(CUSTODY), 'async function refreshSection(', '/** @param own', 'X10 资金托管页转审批回读(refreshSection)'));
  assert.ok(!/\bload\b/.test(body), '资金托管页转审批回读里调了 load:打款方式 / 开放提现网络等别的分区草稿会被换回');
  assert.ok(!/setLoading\(/.test(body), '资金托管页转审批回读翻了 loading:三个 Tab 换成骨架屏');
  for (const [, setter, label] of SECTIONS) {
    assert.ok(!draftWrite(setter).test(body), `资金托管页转审批回读直接写了「${label}」的草稿(${setter})`);
  }
  assert.match(body, /if \(own\) refillSection\(own, json\.data\);/, '资金托管页转审批回读不回填被保存那一块 —— 被还原成旧值的那一项界面上还显示着新值');
});

test('③ 资金托管草稿只有一个写入口:refillSection 一个分区一个 setter,每个保存按钮传自己的分区', () => {
  const src = read(CUSTODY);
  const all = code(src);
  const refill = code(regionFrom(src, 'const refillSection = useCallback(', 'const applyDefaults = useCallback(', 'X10 资金托管页分区回填(refillSection)'));
  for (const [section, setter, label, saveCall, tag] of SECTIONS) {
    const line = refill.split('\n').find((l) => l.includes(`case '${section}':`));
    assert.ok(line, `资金托管页 refillSection 里没有「${label}」(${section})这一支 —— 首次加载 / 保存后这一块不回显`);
    const writes = [...line!.matchAll(/\b(set[A-Z]\w*)\(/g)].map((m) => m[1]);
    assert.deepEqual(writes, [setter], `资金托管页 refillSection 的「${label}」一支写了 ${writes.join('、')},应只写 ${setter} —— 保存这一块会冲掉别的分区草稿`);
    const n = (all.match(new RegExp(draftWrite(setter).source, 'g')) ?? []).length;
    assert.equal(n, 1, `资金托管页「${label}」的草稿被服务端数据写了 ${n} 处,应只在 refillSection 里写 1 处 —— 多出来那处会冲掉没保存的输入`);
    assert.ok(all.includes(`${saveCall}, '${tag}')`), `资金托管页「${label}」的保存按钮没把自己的分区 '${tag}' 传进 put —— 保存后这一块不回显`);
  }
  const echo = code(regionFrom(src, 'const applyDefaults = useCallback(', 'const load = useCallback(', 'X10 资金托管页占位默认值(applyDefaults)'));
  for (const [, setter, label] of SECTIONS) {
    assert.ok(!draftWrite(setter).test(echo), `资金托管页 applyDefaults(每次响应都会跑)写了「${label}」的草稿`);
  }
});

test('④ 营销预算保存某一行:不整页重读、不重建全部行草稿,只回填被保存那一行', () => {
  const src = read(BUDGET);
  const save = code(regionFrom(src, 'async function save(scopeKey: string)', 'const budgetCols: ColumnsType<BudgetRow> = [', 'X10 营销预算页行保存(save)'));
  assert.ok(!/\bload\b/.test(save), '营销预算页保存某一行后调了 load:其它行改了没保存的额度会被换回旧值');
  assert.ok(!/setLoading\(/.test(save), '营销预算页保存某一行翻了 loading:整张卡换成骨架屏');
  assert.ok(!/setDrafts\(Object\.fromEntries/.test(save), '营销预算页保存某一行后重建了全部行的草稿:其它行没保存的额度会被换回旧值');
  assert.match(save, /setDrafts\(\(p\) => \(\{ \.\.\.p, \[scopeKey\]: draftOf\(saved\) \}\)\)/, '营销预算页保存后不再回填被保存那一行 —— 那一行不回显服务端规范化的额度');
  const fetchBody = code(regionFrom(src, 'const fetchBudgets = useCallback(', 'const load = useCallback(', 'X10 营销预算页静默取数(fetchBudgets)'));
  assert.ok(!/setDrafts\(|setLoading\(/.test(fetchBody), '营销预算页 fetchBudgets(保存后也走它)写了草稿或翻了 loading:其它行没保存的额度会被换回');
});
