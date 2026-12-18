import test from 'node:test';
import assert from 'node:assert/strict';
import { KIND_REGISTRY, type ReconExceptionKind } from '../src/lib/reconExceptionSpec';
import { D15_HANDLED_KINDS } from '../src/lib/ledgerAuditExceptions';

// 登记表守卫(T14,战役「对账优化」任务卡第 2 节):`KIND_REGISTRY` 里维度含 D15 的每个
// 细类,都必须在 `ledgerAuditExceptions.ts` 的 `D15_HANDLED_KINDS` 里有登记(即有对应的
// 明细查询 + 建单分支)。缺一个就红,点名那个细类 —— 新增 D15 细类的人忘了同批接上
// `open*` 分支时,计数会数出来而差错台永远建不出那一类单子,这条守卫拦的正是这个缺口。

function d15KindsOf(registry: typeof KIND_REGISTRY): ReconExceptionKind[] {
  return (Object.keys(registry) as ReconExceptionKind[]).filter((k) => {
    const dims = registry[k].dimensions;
    return dims !== 'ANY' && (dims as readonly string[]).includes('D15');
  });
}

test('D15 细类数在下限之上(防空转:0 个细类时下面「全部登记」会恒真)', () => {
  const d15 = d15KindsOf(KIND_REGISTRY);
  assert.ok(d15.length >= 4, `只扫到 ${d15.length} 个 D15 细类 —— 扫描口径可能坏了(至少应有四类:漂移账户/借贷不相抵/跨租户凭证/重复系统账户)`);
});

test('D15 每个细类都有对应的建单分支(ledgerAuditExceptions.ts 的 D15_HANDLED_KINDS)', () => {
  const d15 = d15KindsOf(KIND_REGISTRY);
  const missing = d15.filter((k) => !D15_HANDLED_KINDS.includes(k));
  assert.deepEqual(missing, [], `以下 D15 细类没有登记建单分支:${missing.join(', ')}`);
});

test('守卫自证:从登记清单里临时拆掉一个细类(构造 fixture,不改真代码)→ 必须红且点名那一个', () => {
  const d15 = d15KindsOf(KIND_REGISTRY);
  const target = d15[0];
  const handledWithoutTarget = D15_HANDLED_KINDS.filter((k) => k !== target);
  const missing = d15.filter((k) => !handledWithoutTarget.includes(k));
  assert.deepEqual(missing, [target], `拆掉「${target}」之后,比对逻辑应当恰好点名它;实际点名:${missing.join(', ')}`);
});

test('守卫自证:登记清单里不许有 KIND_REGISTRY 没登记过的名字(改名 / 打字错不会静默通过)', () => {
  const known = new Set(Object.keys(KIND_REGISTRY));
  const unknown = D15_HANDLED_KINDS.filter((k) => !known.has(k));
  assert.deepEqual(unknown, [], `以下名字不在 KIND_REGISTRY 里(拼写错 / 改名后没同步):${unknown.join(', ')}`);
});
