# T09 证伪用的破坏注入(只改本 worktree 的文件)。用法:python3 t09-mutate.py <T09-F1|T09-F2|T09-F3>
# 每一处破坏都要求锚点在文件里恰好出现一次,否则直接失败(不许「一个字没改就跑测试」)。
import os
import sys

which = sys.argv[1]
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', '..'))
assert ROOT.endswith('agent-aa51b62dd858839e4'), f'不在 T09 的 worktree 里:{ROOT}'

ACCOUNTS_OLD = """  const accounts: [string, string] = [
    nameOf.get(pair.userA) ?? missingHedgeName(pair.userA),
    nameOf.get(pair.userB) ?? missingHedgeName(pair.userB),
  ];"""

if which == 'T09-F1':
    # 纯函数改回「按用户 id 升序」(改前的口径)
    rel = 'src/lib/lotteryHedge.ts'
    old = ACCOUNTS_OLD
    new = """  const [lo, hi] = [pair.userA, pair.userB].sort();
  const accounts: [string, string] = [
    nameOf.get(lo) ?? missingHedgeName(lo),
    nameOf.get(hi) ?? missingHedgeName(hi),
  ];"""
elif which == 'T09-F2':
    # 风控侧通知文案改回自己拼、名字用另一份顺序(按字典序)
    rel = 'src/lib/risk.ts'
    old = "await notifyOperators(args.tenant.id, p.userA, 'hedge_betting', 'HIGH', alert.message).catch(() => {});"
    new = ("await notifyOperators(args.tenant.id, p.userA, 'hedge_betting', 'HIGH',\n"
           "        `${[...alert.detail.accounts].sort().join(' / ')} 在同一期六合彩押了对立面(${p.optionA} vs ${p.optionB}),且两号已判定关联,疑似刷返佣,请核实。`).catch(() => {});")
elif which == 'T09-F3':
    # 取不到名字的那一位改回「直接过滤掉」(改前的行为)
    rel = 'src/lib/lotteryHedge.ts'
    old = ACCOUNTS_OLD
    new = "  const accounts = [pair.userA, pair.userB].filter((id) => nameOf.has(id)).map((id) => nameOf.get(id)!) as [string, string];"
else:
    raise SystemExit(f'未知的破坏编号 {which}')

path = os.path.join(ROOT, rel)
src = open(path, encoding='utf-8').read()
assert src.count(old) == 1, f'{which}: 锚点出现 {src.count(old)} 次,应为 1'
open(path, 'w', encoding='utf-8').write(src.replace(old, new))
after = open(path, encoding='utf-8').read()
assert new in after and old not in after, f'{which}: 回读没看到破坏态'
print(f'{which}: 已改 {path}')
