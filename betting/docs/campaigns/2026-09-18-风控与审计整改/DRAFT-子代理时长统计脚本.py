#!/usr/bin/env python3
"""子代理运行数据:采集与复盘(原型)。只读本机会话记录,默认只打印,不写任何文件、不联网。

采集(每次运行一行):
    python3 <本文件> --collect [--since YYYY-MM-DD] [--out-dir <目录>]
    不带 --out-dir 只打印 CSV;带了就按「开始日期的月份」写到 <目录>/YYYY-MM.csv,按 agent_id 去重追加(可反复跑)。

复盘(窗口由你手动指定,不必每周一次):
    python3 <本文件> --review --last-days 2
    python3 <本文件> --review --since 2026-09-19 [--until 2026-09-21] [--all]
    默认只看「任务卡类」运行(提示词里带 docs/campaigns/.../task-*.md 路径),--all 连验收 / 走查 / 审核类一并看。
    基线 = 全部历史里同档位的任务卡类运行(不是窗口内的);同档位不足 5 条时写「基线不足」,不做异常判定。

口径:
- 会话记录 = ~/.claude/projects/<项目目录名>/<会话>/subagents/agent-*.jsonl(+ .meta.json)。这是 Claude Code 的内部格式,
  格式变了本脚本会在前置断言处报错退出,而不是静默给空表。
- 模型调用数 = 按 message.id 去重的 assistant 消息数;工具调用数 = tool_use 块数。
- 工具等待 = 每个 tool_result 的时间戳 − 对应 tool_use 所在 assistant 行的时间戳(含权限与执行时间)。
- 墙钟 = 该子代理记录里最早与最晚时间戳之差。
- followups = 首条提示词之外收到的、不是工具结果的用户消息数(≈ 返工 / 追加指令的次数,近似值)。
- 档位取提示词里第一处「T0-3 档」,没有就取「A/B/C 档」,再没有写 -;战役取提示词里的 docs/campaigns/<目录>。
- 只落计数与标签,不含任何对话内容。
自证(2026-09-21):TW1 / TW2 / TW3 / TW4 的工具调用数 188 / 153 / 232 / 201 与完成通知逐个吻合,墙钟与 git 时间戳互证。
"""
import argparse, csv, collections, datetime, glob, json, os, re, statistics, sys

DEFAULT_PROJECT = '~/.claude/projects/-Users-luckin-Documents-AI-betting-saas/'
COLUMNS = ['agent_id', 'start', 'agent_type', 'description', 'campaign', 'task', 'tier', 'model',
           'wall_min', 'model_calls', 'tool_calls', 'tool_wait_min', 'test_wait_min', 'typecheck_wait_min',
           'browser_calls', 'output_k', 'cache_read_m', 'ctx_start_k', 'ctx_end_k', 'followups']


def ts(s):
    return datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()


def kind(name, inp):
    if name == 'Bash':
        c = inp.get('command') or ''
        if 'heavy-gate' in c or 'npm test' in c or 'tsx --test' in c:
            return 'test'
        if 'typecheck' in c or 'tsc' in c:
            return 'typecheck'
        return 'bash_other'
    if name.startswith('mcp__Claude_Browser') or name.startswith('mcp__claude-in-chrome'):
        return 'browser'
    return 'other'


def first_text(o):
    c = o.get('message', {}).get('content')
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return ' '.join(b.get('text', '') for b in c if isinstance(b, dict) and b.get('type') == 'text')
    return ''


def parse_agent(meta_path):
    meta = json.load(open(meta_path))
    f = meta_path.replace('.meta.json', '.jsonl')
    if not os.path.exists(f):
        return None
    events = []
    for line in open(f, errors='ignore'):
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if o.get('timestamp'):
            events.append(o)
    if len(events) < 2:
        return None
    events.sort(key=lambda o: o['timestamp'])
    t0, t1 = ts(events[0]['timestamp']), ts(events[-1]['timestamp'])
    prompt = ''
    seen, calls, tool_calls = set(), 0, 0
    out = cread = 0
    ctx0 = ctxn = None
    model = ''
    started = {}
    waits = collections.Counter()
    browser_calls = 0
    followups = 0
    first_user_seen = False
    for o in events:
        t = ts(o['timestamp'])
        msg = o.get('message', {}) or {}
        if o.get('type') == 'assistant':
            mid = msg.get('id')
            u = msg.get('usage') or {}
            if mid not in seen:
                seen.add(mid)
                calls += 1
                out += u.get('output_tokens', 0)
                cread += u.get('cache_read_input_tokens', 0)
                ctx = u.get('input_tokens', 0) + u.get('cache_creation_input_tokens', 0) + u.get('cache_read_input_tokens', 0)
                if ctx0 is None:
                    ctx0 = ctx
                ctxn = ctx
                if not model:
                    model = msg.get('model', '') or ''
            content = msg.get('content')
            if isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get('type') == 'tool_use' and b['id'] not in started:
                        k = kind(b.get('name', ''), b.get('input') or {})
                        started[b['id']] = (t, k)
                        tool_calls += 1
                        if k == 'browser':
                            browser_calls += 1
        elif o.get('type') == 'user':
            content = msg.get('content')
            has_result = False
            if isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get('type') == 'tool_result':
                        has_result = True
                        if b.get('tool_use_id') in started:
                            st, k = started.pop(b['tool_use_id'])
                            waits[k] += max(0, t - st)
            if not has_result:
                if not first_user_seen:
                    first_user_seen = True
                    prompt = first_text(o)
                else:
                    followups += 1
    camp = re.search(r'docs/campaigns/([^/\s`」"\'\\]+)', prompt)
    task = re.search(r'task-([a-z0-9]+)-', prompt)
    tier = re.search(r'(T[0-3])\s*档', prompt) or re.search(r'(?<![A-Za-z])([ABC])\s*档', prompt)
    total_wait = sum(waits.values())
    return {
        'agent_id': os.path.basename(f)[len('agent-'):-len('.jsonl')],
        'start': datetime.datetime.fromtimestamp(t0).strftime('%Y-%m-%d %H:%M'),
        'agent_type': meta.get('agentType', ''),
        'description': (meta.get('description', '') or '').replace('\n', ' ')[:40],
        'campaign': camp.group(1) if camp else '-',
        'task': task.group(1) if task else '-',
        'tier': tier.group(1) if tier else '-',
        'model': model,
        'wall_min': round((t1 - t0) / 60, 1),
        'model_calls': calls,
        'tool_calls': tool_calls,
        'tool_wait_min': round(total_wait / 60, 1),
        'test_wait_min': round(waits['test'] / 60, 1),
        'typecheck_wait_min': round(waits['typecheck'] / 60, 1),
        'browser_calls': browser_calls,
        'output_k': round(out / 1000),
        'cache_read_m': round(cread / 1e6, 1),
        'ctx_start_k': round((ctx0 or 0) / 1000),
        'ctx_end_k': round((ctxn or 0) / 1000),
        'followups': followups,
    }


def collect(project, since):
    metas = glob.glob(os.path.expanduser(project) + '*/subagents/*.meta.json')
    if not metas:
        sys.exit('前置断言失败:没扫到任何子代理记录(目录不对,或记录已被清理,或 Claude Code 的存放格式变了)。')
    rows, skipped = [], 0
    for m in metas:
        r = parse_agent(m)
        if r is None:
            skipped += 1
            continue
        if since and r['start'][:10] < since:
            continue
        rows.append(r)
    if not rows:
        sys.exit('前置断言失败:扫到 %d 个记录文件但一条都没解析出来(格式可能变了)。' % len(metas))
    ok = sum(1 for r in rows if r['tool_calls'] > 0)
    if ok < len(rows) * 0.5:
        sys.exit('前置断言失败:超过一半的子代理记录里没有任何工具调用,解析口径很可能已失效,不要相信这份结果。')
    rows.sort(key=lambda r: r['start'])
    print('# 扫描 %d 个子代理文件,解析 %d 条,跳过 %d 条(无时间戳 / 太短)' % (len(metas), len(rows), skipped), file=sys.stderr)
    return rows


def write_rows(rows, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    by_month = collections.defaultdict(list)
    for r in rows:
        by_month[r['start'][:7]].append(r)
    for month, rs in sorted(by_month.items()):
        path = os.path.join(out_dir, month + '.csv')
        have = set()
        exists = os.path.exists(path)
        if exists:
            with open(path, newline='', encoding='utf-8') as fh:
                have = {row['agent_id'] for row in csv.DictReader(fh)}
        new = [r for r in rs if r['agent_id'] not in have]
        with open(path, 'a', newline='', encoding='utf-8') as fh:
            w = csv.DictWriter(fh, fieldnames=COLUMNS)
            if not exists:
                w.writeheader()
            w.writerows(new)
        print('%s:新增 %d 条,已有 %d 条' % (path, len(new), len(have)), file=sys.stderr)


def is_card(r):
    return r['campaign'] != '-' and r['task'] != '-'


def med(xs):
    return statistics.median(xs) if xs else 0


def p75(xs):
    return statistics.quantiles(xs, n=4)[2] if len(xs) >= 2 else (xs[0] if xs else 0)


def review(rows, since, until, include_all):
    win = [r for r in rows if since <= r['start'][:10] <= until and (include_all or is_card(r))]
    hist = [r for r in rows if is_card(r) and r['wall_min'] > 1]
    print('# 子代理运行复盘  窗口 %s ~ %s  %s' % (since, until, '(含验收 / 走查类)' if include_all else '(仅任务卡类)'))
    print()
    if not win:
        print('窗口内没有运行记录。')
        return
    print('窗口内 %d 条;战役分布:%s' % (len(win), '、'.join('%s×%d' % kv for kv in collections.Counter(r['campaign'] for r in win).most_common())))
    print()
    print('## 按档位(窗口内)')
    print()
    print('| 档位 | 条数 | 墙钟中位 | 墙钟 P75 | 工具调用中位 | 工具等待占比中位 | 浏览器调用占比中位 | 缓存读中位(M) | 有追加指令的 |')
    print('|---|---|---|---|---|---|---|---|---|')
    for tier in sorted({r['tier'] for r in win}):
        g = [r for r in win if r['tier'] == tier]
        share = [r['tool_wait_min'] / r['wall_min'] for r in g if r['wall_min'] > 0]
        bshare = [r['browser_calls'] / r['tool_calls'] for r in g if r['tool_calls'] > 0]
        print('| %s | %d | %.1f | %.1f | %d | %d%% | %d%% | %.1f | %d |' % (
            tier, len(g), med([r['wall_min'] for r in g]), p75([r['wall_min'] for r in g]),
            med([r['tool_calls'] for r in g]), 100 * med(share), 100 * med(bshare),
            med([r['cache_read_m'] for r in g]), sum(1 for r in g if r['followups'] > 0)))
    print()
    print('## 异常单(墙钟或工具调用超过同档历史中位的 1.5 倍;同档历史不足 5 条则不判)')
    print()
    base = {}
    for tier in {r['tier'] for r in hist}:
        if tier == '-':
            continue  # 没有档位标签的历史卡(T 档规范之前的)彼此不可比,不判
        g = [r for r in hist if r['tier'] == tier]
        if len(g) >= 5:
            base[tier] = (med([r['wall_min'] for r in g]), med([r['tool_calls'] for r in g]), len(g))
    hits = []
    for r in win:
        b = base.get(r['tier'])
        if not b:
            continue
        why = []
        if r['wall_min'] > 1.5 * b[0]:
            why.append('墙钟 %.1f > 1.5×%.1f' % (r['wall_min'], b[0]))
        if r['tool_calls'] > 1.5 * b[1]:
            why.append('工具调用 %d > 1.5×%d' % (r['tool_calls'], b[1]))
        if why:
            hits.append((r, '；'.join(why), b[2]))
    if hits:
        for r, why, n in hits:
            print('- %s %s(%s · %s):%s(基线 %d 条)' % (r['start'], r['description'], r['campaign'], r['tier'], why, n))
    else:
        print('无。' + ('' if base else '(所有档位的历史基线都不足 5 条)'))
    print()
    print('## 明细')
    print()
    print('| 开始 | 任务 | 战役 | 档 | 墙钟 | 工具调用 | 工具等待 | 测试等待 | 浏览器 | 缓存读M | 追加 |')
    print('|---|---|---|---|---|---|---|---|---|---|---|')
    for r in sorted(win, key=lambda r: r['start']):
        print('| %s | %s | %s | %s | %.1f | %d | %.1f | %.1f | %d | %.1f | %d |' % (
            r['start'], r['description'], r['campaign'][:16], r['tier'], r['wall_min'], r['tool_calls'],
            r['tool_wait_min'], r['test_wait_min'], r['browser_calls'], r['cache_read_m'], r['followups']))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--collect', action='store_true')
    ap.add_argument('--review', action='store_true')
    ap.add_argument('--since', default='')
    ap.add_argument('--until', default='')
    ap.add_argument('--last-days', type=int, default=0)
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--out-dir', default='')
    ap.add_argument('--project', default='', help='记录目录名(~/.claude/projects/ 下的那一层),默认主项目')
    a = ap.parse_args()
    if a.collect == a.review:
        ap.error('--collect 与 --review 二选一')
    project = DEFAULT_PROJECT if not a.project else '~/.claude/projects/' + a.project.strip('/') + '/'
    today = datetime.date.today()
    if a.review:
        if a.last_days:
            since = (today - datetime.timedelta(days=a.last_days - 1)).isoformat()
        else:
            since = a.since or (today - datetime.timedelta(days=1)).isoformat()
        until = a.until or today.isoformat()
        review(collect(project, ''), since, until, a.all)
    else:
        rows = collect(project, a.since)
        if a.out_dir:
            write_rows(rows, a.out_dir)
        else:
            w = csv.DictWriter(sys.stdout, fieldnames=COLUMNS)
            w.writeheader()
            w.writerows(rows)


if __name__ == '__main__':
    main()
