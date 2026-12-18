#!/usr/bin/env python3
"""token 用量统计(只读本机会话记录,不联网、不改任何文件)。

用法:python3 docs/inventory/audit-2026-09-21-token用量-统计脚本.py [--recent N] [--since YYYY-MM-DD] [--project <记录目录名>]
      在某个 worktree 里新开的会话,记录落在另一个目录(名字 = 该路径把 / 和 . 换成 -),用 --project 指过去。
配套方案:audit-2026-09-21-token用量与优化方案.md。实施后用同一份脚本复跑,对比「验收指标」。

口径:
- 会话记录目录 = ~/.claude/projects/<项目目录名>/,主会话是 *.jsonl,子代理记录在子目录里(路径含 subagent)。
- 一次模型调用的流式分块会重复带同一份 usage,按 (文件, message.id, requestId) 去重后再加总。
- 「调用时上下文」= input + cache_creation + cache_read;「缓存读」= cache_read。
- 成本权重 0.1(缓存读)/ 1.25(缓存写)/ 5(输出)是标准价格比例的估算,只用来看占比,不是账单。
"""
import argparse, collections, glob, json, os, time

PROJECT = os.path.expanduser('~/.claude/projects/-Users-luckin-Documents-AI-betting-saas/')
ap = argparse.ArgumentParser()
ap.add_argument('--recent', type=int, default=0, help='只看最近修改的 N 个记录文件(0=全部)')
ap.add_argument('--since', default='', help='只看该日期(含)之后修改的记录文件')
ap.add_argument('--project', default='', help='记录目录名(~/.claude/projects/ 下的那一层),默认主项目')
args = ap.parse_args()

if args.project:
    PROJECT = os.path.expanduser('~/.claude/projects/') + args.project.strip('/') + '/'
files = glob.glob(PROJECT + '**/*.jsonl', recursive=True)
files.sort(key=os.path.getmtime)
if args.since:
    t0 = time.mktime(time.strptime(args.since, '%Y-%m-%d'))
    files = [f for f in files if os.path.getmtime(f) >= t0]
if args.recent:
    files = files[-args.recent:]

seen = set()
calls = []                      # (is_sub, ctx, cache_read)
groups = {False: collections.Counter(), True: collections.Counter()}
firsts = {False: [], True: []}
sub_calls = []                  # 每个子代理的调用数
out_chars = collections.Counter()
tool_chars = collections.Counter(); tool_n = collections.Counter()


def bash_kind(cmd):
    if any(k in cmd for k in ('npm test', 'tsx --test', 'typecheck', 'tsc')):
        return 'Bash:测试/类型检查'
    if 'e2e' in cmd:
        return 'Bash:e2e'
    if cmd.strip().startswith('git'):
        return 'Bash:git'
    return 'Bash:其它'


for f in files:
    is_sub = 'subagent' in f
    idmap = {}
    first = None
    n_calls = 0
    for line in open(f, errors='ignore'):
        try:
            o = json.loads(line)
        except ValueError:
            continue
        m = o.get('message') or {}
        if o.get('type') == 'assistant':
            for b in (m.get('content') or []):
                if not isinstance(b, dict):
                    continue
                t = b.get('type')
                if t == 'thinking':
                    out_chars['思考'] += len(b.get('thinking', ''))
                elif t == 'text':
                    out_chars['正文'] += len(b.get('text', ''))
                elif t == 'tool_use':
                    name = b['name']
                    inp = b.get('input') or {}
                    kind = bash_kind(inp.get('command') or '') if name == 'Bash' else name
                    idmap[b['id']] = 'mcp' if name.startswith('mcp__') else kind
                    grp = '命令' if name == 'Bash' else '写文件/改文件' if name in ('Write', 'Edit') else '其它工具参数'
                    out_chars[grp] += len(json.dumps(inp, ensure_ascii=False))
            u = m.get('usage')
            if u:
                key = (f, m.get('id'), o.get('requestId'))
                if key in seen:
                    continue
                seen.add(key)
                cr = u.get('cache_read_input_tokens', 0)
                cc = u.get('cache_creation_input_tokens', 0)
                i = u.get('input_tokens', 0)
                g = groups[is_sub]
                g['n'] += 1; g['cr'] += cr; g['cc'] += cc; g['out'] += u.get('output_tokens', 0)
                calls.append((is_sub, cr + cc + i, cr))
                n_calls += 1
                if first is None:
                    first = cr + cc + i
        elif o.get('type') == 'user' and isinstance(m.get('content'), list):
            for b in m['content']:
                if isinstance(b, dict) and b.get('type') == 'tool_result':
                    t = b.get('content')
                    n = len(t) if isinstance(t, str) else sum(len(x.get('text', '')) for x in t if isinstance(x, dict))
                    nm = idmap.get(b.get('tool_use_id'), '未归属')
                    tool_chars[nm] += n; tool_n[nm] += 1
    if first is not None:
        firsts[is_sub].append(first)
        if is_sub:
            sub_calls.append(n_calls)


def med(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else 0


print('== 1. 总量(记录文件 %d 个)==' % len(files))
tot = collections.Counter()
for is_sub, name in ((False, '主会话'), (True, '子代理')):
    g = groups[is_sub]; tot.update(g)
    print('%-4s 文件%4d  调用%6d  缓存读%6.2fB  缓存写%5.0fM  输出%5.1fM  首轮上下文中位%4.0fK' % (
        name, len(firsts[is_sub]), g['n'], g['cr'] / 1e9, g['cc'] / 1e6, g['out'] / 1e6, med(firsts[is_sub]) / 1e3))
if tot['n']:
    u_cr, u_cc, u_out = tot['cr'] * 0.1, tot['cc'] * 1.25, tot['out'] * 5
    s = u_cr + u_cc + u_out
    print('成本占比(估):缓存读 %.0f%% · 缓存写 %.0f%% · 输出 %.0f%%' % (100 * u_cr / s, 100 * u_cc / s, 100 * u_out / s))
    print('子代理占缓存读 %.0f%%;每次调用平均读 %.0fK' % (100 * groups[True]['cr'] / tot['cr'], tot['cr'] / tot['n'] / 1e3))
    if sub_calls:
        print('每个子代理调用数:平均 %.0f · 中位 %d · 最大 %d' % (sum(sub_calls) / len(sub_calls), med(sub_calls), max(sub_calls)))
    base = med(firsts[False] + firsts[True])
    print('开场基线(首轮上下文中位)%.0fK → 全部调用里重复读取它的份额约 %.0f%%' % (base / 1e3, 100 * base * tot['n'] / tot['cr']))

print('\n== 2. 调用时上下文分位数(K)==')
ctxs = sorted(c[1] for c in calls)
if ctxs:
    print('P25/P50/P75/P90: %s' % [int(ctxs[int(len(ctxs) * q)] / 1e3) for q in (.25, .5, .75, .9)])

print('\n== 3. 自动压缩窗口模拟(只算削掉超窗部分的缓存读,未扣压缩自身开销)==')
R = sum(c[2] for c in calls) or 1
for w in (300e3, 400e3, 500e3, 600e3):
    cut = sum(max(0, c[2] - w) for c in calls if c[1] > w)
    over = sum(1 for c in calls if c[1] > w)
    print('窗口%dK:超窗调用占 %.0f%% · 缓存读可削 %.0f%%' % (w / 1e3, 100 * over / len(calls), 100 * cut / R))

print('\n== 4. 输出内容构成(字符数;转录里的思考可能是摘要,偏低)==')
for k, v in out_chars.most_common():
    print('%-8s %6.2fM 字符' % (k, v / 1e6))

print('\n== 5. 工具结果体量(字符,前 10)==')
for k, v in tool_chars.most_common(10):
    print('%-18s %6d 次  %6.2fM  均 %5.0f' % (k, tool_n[k], v / 1e6, v / tool_n[k]))
