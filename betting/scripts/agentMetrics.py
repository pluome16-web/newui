#!/usr/bin/env python3
"""子代理运行数据:采集与复盘(正式版,D-399 / TM1)。只读本机会话记录,不联网,不改产品代码。

来历:本文件是 `docs/campaigns/2026-09-18-风控与审计整改/DRAFT-子代理时长统计脚本.py`(原型)的正式版,
解析口径与列结构与原型一致;正式版加了更严格的结构性前置校验(见下方「前置断言」)与 --review 的
--write 落盘选项。范围是整个项目,不属于任何一个战役。

采集(每次运行一行,默认只打印,不落盘):
    python3 scripts/agentMetrics.py --collect [--since YYYY-MM-DD] [--out-dir <目录>]
    不带 --out-dir 只打印 CSV 到标准输出;带了就按「开始日期的月份」写到 <目录>/YYYY-MM.csv,
    按 agent_id 去重追加(可反复跑,不产生重复行)。

复盘(窗口由人手动指定,不是定时任务;默认只打印,不落盘):
    python3 scripts/agentMetrics.py --review --last-days 2
    python3 scripts/agentMetrics.py --review --since 2026-09-19 [--until 2026-09-21] [--all] [--write]
    默认只看「任务卡类」运行(提示词里带 docs/campaigns/.../task-*.md 路径撑出的战役/任务号),
    --all 连验收 / 走查 / 审核类一并看。--write 额外把同样的内容落到 docs/metrics/review-<今天日期>.md
    (不传 --write 就只打印,不新增文件 —— 这是原型本来就有的默认行为,正式版沿用,只是新增了
    --write 这个此前不存在的可选落盘出口)。
    基线 = 全部历史里同档位的任务卡类运行(不是窗口内的);同档位不足 5 条时该档不参与异常判定。

口径:
- 会话记录 = ~/.claude/projects/<项目目录名>/<会话>/subagents/agent-*.jsonl(+ .meta.json)。这是 Claude Code
  的内部格式,格式变了本脚本在前置断言处报错退出并点名是哪个字段对不上,不静默给空表。
- 模型调用数 = 按 message.id 去重的 assistant 消息数;工具调用数 = tool_use 块数。
- 工具等待 = 每个 tool_result 的时间戳 − 对应 tool_use 所在 assistant 行的时间戳(含权限确认与执行时间)。
- 墙钟 wall_min = 该子代理记录里最早与最晚时间戳之差(含等待,保留作对照)。
- 等待 idle_min = 子代理已停下、等外来消息续开的时长之和(2026-09-25 PO 定,不许改成固定阈值切):
  从「一条助手消息之后没有未完成的工具调用」到「下一条外来的用户消息」之间的时长。
  外来 = 不是工具结果、也不是系统自己插的消息;系统插的三类不算外来、也不结束干活:
  上下文压缩摘要(isCompactSummary)、断流续写 / 技能正文等随轮附带消息(turnCompanion)、
  后台命令完成通知(origin.kind = task-notification —— 后台命令在跑属于工具执行,算干活)。
  工具执行时间(含重活闸排队)一律算干活;停下时仍有未完成工具调用的(被打断)不算等待。
  典型来源:改表结构的卡分两段做,第①段交付后停下,等指挥官合并落库后用消息续开第②段;
  指挥官核验后发返修也同理。
- 干活 active_min = wall_min − idle_min。--review 的档位表、异常判定、明细表都用 active_min。
- followups = 首条提示词之外收到的外来消息数(≈ 返工 / 追加指令次数的近似值)。「外来」与上面「等待」
  共用同一份判定(is_external):系统插的三类(压缩摘要 / 随轮附带 / 后台完成通知)不算追加指令
  (2026-09-27 PO 定;此前压缩摘要也被算成追加指令)。
- 档位按「T 档优先于 A/B/C 档」依次找第一处:提示词里的「T0-3 档」→ 任务卡里的「T0-3 档」→ 提示词里的
  「A/B/C 档」→ 任务卡里的「A/B/C 档」→ 都没有写 -。任务卡 = 提示词里第一个
  docs/campaigns/<战役>/task-*.md 路径,从主工作树读(--cards-root 可改);读不到当作没有,不报错。
  tier_source 列记来源:prompt / card / -。卡文件是「现在」的内容,不是派单那一刻的快照。
  同一个子代理文件里 SendMessage 续开的后续段沿用首条提示词,不另算。
  (2026-09-25 加卡文件来源:战役「对账优化」的提示词只给卡路径,「T3 档」写在卡里。)
  写法两种都认(2026-09-27 PO 定):档位在「档」字前 ——「T3 档」「**T3** 档」;档位在「档」字后,但只认
  「档位 / 流程档 / 验证档 / 验证分档」四个前缀,中间允许「预判」「预期」、冒号、括号与加粗 ——
  「档位预判 **T2**」「流程档 **A**」「验证档 **T3**」「**档位:T1**」「声明档位(B)」。
  前缀限定是为了不把「流程分档 A/B/C 表」「怎么定档」至少 B」这类行文误认成档位;后面紧跟
  / 、 – ~ - 的(「验证档 T2/T3」)是在列举,也不认。
- 战役取提示词里的 docs/campaigns/<目录>。
- description 列只取 Claude Code 记录里的任务短标签(spawn 时的 3-5 词描述,不是完整提示词),再截到
  40 字 —— 经抽样核对(见回报),这个字段从来不是对话正文,风险已低;此处仍做截断与去空白双重防线。
- 只落计数与标签,不含任何对话内容。
自证(2026-09-21):TW1/TW2/TW3/TW4 的工具调用数 188/153/232/201 与完成通知逐个吻合,见 test/agentMetrics.test.ts。
"""
import argparse, csv, collections, datetime, glob, json, os, re, statistics, sys

DEFAULT_PROJECT = '~/.claude/projects/-Users-luckin-Documents-AI-betting-saas/'
COLUMNS = ['agent_id', 'start', 'agent_type', 'description', 'campaign', 'task', 'tier', 'tier_source', 'model',
           'wall_min', 'active_min', 'idle_min', 'model_calls', 'tool_calls', 'tool_wait_min', 'test_wait_min', 'typecheck_wait_min',
           'browser_calls', 'output_k', 'cache_read_m', 'ctx_start_k', 'ctx_end_k', 'followups']

# 事件 type 字段的已知词表。真实记录里见过 assistant / user / attachment(附件占位)/ system / summary /
# tool_result(极少数格式版本);词表变化本身不算错——只有「一个已知值都不沾边」才判定为格式已变。
KNOWN_EVENT_TYPES = {'assistant', 'user', 'attachment', 'system', 'summary', 'tool_result'}

DEFAULT_CARDS_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CARD_PATH_RE = re.compile(r'docs/campaigns/[^/\s`」"\'\\]+/task-[^/\s`」"\'\\]+?\.md')
# 档位写在「档」字后时只认这四个前缀(见顶部口径);两种写法各占一个捕获组,取非空的那个。
TIER_PREFIX = r'(?:档位|流程档|验证分档|验证档)(?:预判|预期)?\s*[::]?\s*[((]?\s*(?:预期)?\s*\**\s*'
# 后面紧跟 / 、 – ~ - 的是在列举或写区间(「验证档 T2/T3」「T0–T3」),不是本单的档位。
TIER_ENUM_TAIL = r'(?!\s*[/、–~-])'
T_TIER_RE = re.compile(r'(T[0-3])\**\s*档|' + TIER_PREFIX + r'(T[0-3])(?![0-9])' + TIER_ENUM_TAIL)
ABC_TIER_RE = re.compile(r'(?<![A-Za-z])([ABC])\**\s*档|' + TIER_PREFIX + r'([ABC])(?![A-Za-z0-9])' + TIER_ENUM_TAIL)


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


def is_system_inserted(o):
    """系统自己插进对话的用户消息:不是外来消息,不结束干活(见顶部「等待」口径)。"""
    return bool(o.get('isCompactSummary') or o.get('turnCompanion')
                or (o.get('origin') or {}).get('kind') == 'task-notification')


def is_external(o, has_result):
    """外来消息:等待(idle)与追加指令(followups)共用这一份判定,不许各写一份。"""
    return not has_result and not is_system_inserted(o)


def read_card(prompt, cards_root):
    m = CARD_PATH_RE.search(prompt)
    if not m:
        return ''
    try:
        with open(os.path.join(cards_root, m.group(0)), encoding='utf-8', errors='ignore') as fh:
            return fh.read()
    except OSError:
        return ''


def pick_tier(prompt, card):
    for text, pat, source in ((prompt, T_TIER_RE, 'prompt'), (card, T_TIER_RE, 'card'),
                              (prompt, ABC_TIER_RE, 'prompt'), (card, ABC_TIER_RE, 'card')):
        m = pat.search(text)
        if m:
            return m.group(1) or m.group(2), source
    return '-', '-'


def first_text(o):
    c = o.get('message', {}).get('content')
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return ' '.join(b.get('text', '') for b in c if isinstance(b, dict) and b.get('type') == 'text')
    return ''


class SchemaError(SystemExit):
    """记录格式对不上预期时抛出;继承 SystemExit 所以未被上层捕获时直接非 0 退出。"""

    def __init__(self, msg):
        super().__init__('前置断言失败:' + msg)


def load_events(path):
    """读取一个 jsonl 文件,做结构性前置校验,不吞异常。

    校验分两层:
    1. 太短(< 2 条带时间戳的事件)—— 视为正常现象(会话被取消 / 刚起步),静默跳过,返回 None。
    2. 事件数够但结构不对(type 字段的取值全不在已知词表内;或 assistant 事件缺 message / message 缺 id;
       或 tool_use 块缺 id)—— 判定为记录格式已变,报错退出并点名具体字段,不静默继续。
    """
    events = []
    type_votes = collections.Counter()
    for line in open(path, errors='ignore'):
        line = line.strip()
        if not line:
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue  # 单行 JSON 损坏当噪声跳过,不代表整份记录格式变了
        if not isinstance(o, dict) or 'timestamp' not in o:
            continue
        events.append(o)
        if 'type' in o:
            type_votes[o['type']] += 1

    if len(events) < 2:
        return None

    seen_types = set(type_votes)
    if not seen_types:
        raise SchemaError(
            '%s 里 %d 条带时间戳的事件全都没有 type 字段,记录格式可能已变'
            '(字段被改名,例如原来的 type 现在叫别的名字),拒绝继续解析。' % (path, len(events)))
    if not (seen_types & KNOWN_EVENT_TYPES):
        raise SchemaError(
            '%s 里所有事件的 type 字段取值(%s)都不在已知词表(%s)内,'
            '记录格式可能已变(字段被改名或取值被改),拒绝继续解析。'
            % (path, '、'.join(sorted(seen_types)), '、'.join(sorted(KNOWN_EVENT_TYPES))))

    for o in events:
        if o.get('type') != 'assistant':
            continue
        msg = o.get('message')
        if not isinstance(msg, dict):
            raise SchemaError('%s 里有 assistant 事件缺少 message 字段(或类型不是对象),记录格式可能已变。' % path)
        if 'id' not in msg:
            raise SchemaError('%s 里 assistant 事件的 message 缺少 id 字段,记录格式可能已变'
                               '(无法按 message.id 去重模型调用数)。' % path)
        content = msg.get('content')
        if isinstance(content, list):
            for b in content:
                if isinstance(b, dict) and b.get('type') == 'tool_use' and 'id' not in b:
                    raise SchemaError('%s 里有 tool_use 块缺少 id 字段,记录格式可能已变'
                                       '(无法与 tool_result 配对计算工具等待时长)。' % path)

    events.sort(key=lambda o: o['timestamp'])
    return events


def parse_agent(meta_path, cards_root=DEFAULT_CARDS_ROOT):
    try:
        meta = json.load(open(meta_path))
    except ValueError:
        raise SchemaError('%s 不是合法 JSON,记录格式可能已变。' % meta_path)
    if not isinstance(meta, dict):
        raise SchemaError('%s 顶层不是一个对象,记录格式可能已变。' % meta_path)

    f = meta_path.replace('.meta.json', '.jsonl')
    if not os.path.exists(f):
        return None
    events = load_events(f)
    if events is None:
        return None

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
    idle = 0.0
    # 等待口径:pending 只看「最近一条助手消息」发出的工具调用 —— 新的助手消息出现即说明此前的
    # 工具结果都已回来(没回来的是被打断的孤儿调用,不能让它永远挡住后面的停下判定)。
    pending, pending_mid = set(), None
    stopped_at = None  # 子代理停下的时刻:最近一条助手消息之后没有未完成的工具调用
    for o in events:
        t = ts(o['timestamp'])
        msg = o.get('message', {}) or {}
        if o.get('type') == 'assistant':
            mid = msg.get('id')
            if mid != pending_mid:
                pending, pending_mid = set(), mid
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
                pending.update(b['id'] for b in content if isinstance(b, dict) and b.get('type') == 'tool_use')
                for b in content:
                    if isinstance(b, dict) and b.get('type') == 'tool_use' and b['id'] not in started:
                        k = kind(b.get('name', ''), b.get('input') or {})
                        started[b['id']] = (t, k)
                        tool_calls += 1
                        if k == 'browser':
                            browser_calls += 1
            stopped_at = None if pending else t
        elif o.get('type') == 'user':
            content = msg.get('content')
            has_result = False
            if isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get('type') == 'tool_result':
                        has_result = True
                        pending.discard(b.get('tool_use_id'))
                        if b.get('tool_use_id') in started:
                            st, k = started.pop(b['tool_use_id'])
                            waits[k] += max(0, t - st)
            if not is_external(o, has_result):
                stopped_at = None
            elif not first_user_seen:
                first_user_seen = True
                prompt = first_text(o)
            else:
                followups += 1
                if stopped_at is not None:
                    idle += max(0, t - stopped_at)
                stopped_at = None

    camp = re.search(r'docs/campaigns/([^/\s`」"\'\\]+)', prompt)
    task = re.search(r'task-([a-z0-9]+)-', prompt)
    tier, tier_source = pick_tier(prompt, '' if T_TIER_RE.search(prompt) else read_card(prompt, cards_root))
    total_wait = sum(waits.values())
    description = (meta.get('description', '') or '').replace('\n', ' ').replace('\r', ' ').strip()[:40]
    return {
        'agent_id': os.path.basename(f)[len('agent-'):-len('.jsonl')],
        'start': datetime.datetime.fromtimestamp(t0).strftime('%Y-%m-%d %H:%M'),
        'agent_type': meta.get('agentType', ''),
        'description': description,
        'campaign': camp.group(1) if camp else '-',
        'task': task.group(1) if task else '-',
        'tier': tier,
        'tier_source': tier_source,
        'model': model,
        'wall_min': round((t1 - t0) / 60, 1),
        'active_min': round((t1 - t0 - idle) / 60, 1),
        'idle_min': round(idle / 60, 1),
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


def collect(records_dir, since, cards_root=DEFAULT_CARDS_ROOT):
    """records_dir:形如 '<...>/subagents' 的父层目录集合的 glob 根(即 <project>/*/subagents/*.meta.json)。"""
    if not os.path.isdir(records_dir):
        sys.exit('前置断言失败:记录目录不存在:%s' % records_dir)
    metas = sorted(glob.glob(os.path.join(records_dir, '*', 'subagents', '*.meta.json')))
    if not metas:
        sys.exit('前置断言失败:%s 下没扫到任何子代理记录(目录是空的,或记录已被清理,或存放格式变了)。' % records_dir)
    rows, skipped = [], 0
    for m in metas:
        r = parse_agent(m, cards_root)
        if r is None:
            skipped += 1
            continue
        if since and r['start'][:10] < since:
            continue
        rows.append(r)
    if not rows:
        sys.exit('前置断言失败:扫到 %d 个记录文件但一条都没解析出来(太短或被 --since 过滤掉了)。' % len(metas))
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
                reader = csv.DictReader(fh)
                if reader.fieldnames != COLUMNS:
                    sys.exit('前置断言失败:%s 的表头与当前列结构不同(口径改过),不能按行追加;'
                             '先把旧文件挪走再整份重写。' % path)
                have = {row['agent_id'] for row in reader}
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


def build_review(rows, since, until, include_all):
    """返回复盘正文(字符串列表,每行一条),供打印与落盘共用同一份内容。"""
    win = [r for r in rows if since <= r['start'][:10] <= until and (include_all or is_card(r))]
    hist = [r for r in rows if is_card(r) and r['active_min'] > 1]
    out = []
    out.append('# 子代理运行复盘  窗口 %s ~ %s  %s' % (since, until, '(含验收 / 走查类)' if include_all else '(仅任务卡类)'))
    out.append('')
    if not win:
        out.append('窗口内没有运行记录。')
        return out
    out.append('## 数据')
    out.append('')
    out.append('窗口内 %d 条;战役分布:%s' % (len(win), '、'.join('%s×%d' % kv for kv in collections.Counter(r['campaign'] for r in win).most_common())))
    out.append('')
    out.append('| 档位 | 条数 | 干活中位 | 干活 P75 | 工具调用中位 | 工具等待占比中位 | 浏览器调用占比中位 | 缓存读中位(M) | 有追加指令的 |')
    out.append('|---|---|---|---|---|---|---|---|---|')
    tier_stats = {}
    for tier in sorted({r['tier'] for r in win}):
        g = [r for r in win if r['tier'] == tier]
        share = [r['tool_wait_min'] / r['active_min'] for r in g if r['active_min'] > 0]
        bshare = [r['browser_calls'] / r['tool_calls'] for r in g if r['tool_calls'] > 0]
        tier_stats[tier] = {
            'n': len(g), 'active_med': med([r['active_min'] for r in g]), 'active_p75': p75([r['active_min'] for r in g]),
            'tool_med': med([r['tool_calls'] for r in g]), 'wait_share': med(share), 'browser_share': med(bshare),
            'cache_med': med([r['cache_read_m'] for r in g]), 'followups_n': sum(1 for r in g if r['followups'] > 0),
        }
        s = tier_stats[tier]
        out.append('| %s | %d | %.1f | %.1f | %d | %d%% | %d%% | %.1f | %d |' % (
            tier, s['n'], s['active_med'], s['active_p75'], s['tool_med'], 100 * s['wait_share'],
            100 * s['browser_share'], s['cache_med'], s['followups_n']))
    out.append('')
    out.append('## 异常(干活时长或工具调用超过同档历史中位的 1.5 倍;同档历史不足 5 条则不判)')
    out.append('')
    base = {}
    for tier in {r['tier'] for r in hist}:
        if tier == '-':
            continue
        g = [r for r in hist if r['tier'] == tier]
        if len(g) >= 5:
            base[tier] = (med([r['active_min'] for r in g]), med([r['tool_calls'] for r in g]), len(g))
    hits = []
    for r in win:
        b = base.get(r['tier'])
        if not b:
            continue
        why = []
        if r['active_min'] > 1.5 * b[0]:
            why.append('干活 %.1f 分 > 1.5×%.1f' % (r['active_min'], b[0]))
        if r['tool_calls'] > 1.5 * b[1]:
            why.append('工具调用 %d > 1.5×%d' % (r['tool_calls'], b[1]))
        if why:
            hits.append((r, '；'.join(why), b[2]))
    if hits:
        for r, why, n in hits:
            out.append('- %s %s(%s · %s):%s(基线 %d 条)' % (r['start'], r['description'], r['campaign'], r['tier'], why, n))
    else:
        out.append('无。' + ('' if base else '(所有档位的历史基线都不足 5 条)'))
    out.append('')
    out.append('## 建议')
    out.append('')
    suggestions = []
    thin_tiers = sorted(t for t in tier_stats if t not in base and t != '-')
    if thin_tiers:
        suggestions.append((
            '%s 档本轮窗口出现但历史基线不足 5 条,暂不能判断是否异常' % '、'.join(thin_tiers),
            '基线表 base 里这些档位的历史任务卡类运行数 < 5',
            '不适用(这条是「先攒样本」,不是省时动作)',
            '样本不足会把正常波动误判成异常,或反过来把真异常当噪声放过',
            '同档累计满 5 条历史任务卡后重跑复盘,看这几条是否仍然偏离',
        ))
    for tier, s in sorted(tier_stats.items()):
        if s['browser_share'] >= 0.3 and s['n'] >= 3:
            suggestions.append((
                '%s 档浏览器调用占比中位达 %d%%,值得看这些单里是否有能省掉的重复走查' % (tier, round(100 * s['browser_share'])),
                '窗口内 %s 档 %d 条运行的浏览器调用占工具调用中位 %d%%' % (tier, s['n'], round(100 * s['browser_share'])),
                '按草案 §0 的粗略换算(每次工具调用约 11.6 秒),数量级估算,不是精确值',
                '浏览器调用常是实机验收的必要步骤,一刀切减少可能漏掉渲染层缺陷',
                '若之后该档漏检类问题(渲染 / 玩家可见文案)增多,说明减错了方向,应恢复',
            ))
        if s['followups_n'] and s['n'] and s['followups_n'] / s['n'] >= 0.3:
            suggestions.append((
                '%s 档有追加指令的比例达 %d%%,值得看任务卡描述是否不够清楚' % (tier, round(100 * s['followups_n'] / s['n'])),
                '窗口内 %s 档 %d 条里有 %d 条出现过追加指令(followups > 0)' % (tier, s['n'], s['followups_n']),
                '不适用(这条指向任务卡写法,不是省执行时间)',
                'followups 也可能是合理的范围澄清,不都是任务卡没写清楚',
                '若同一类任务卡反复出现追加指令,该类任务卡模板应补上被追问的那部分',
            ))
    if not suggestions:
        out.append('本窗口没有触发任何建议规则(异常单为空、各档浏览器占比与追加指令比例都在阈值内)。')
    else:
        for title, basis, save_est, miss_risk, revert in suggestions:
            out.append('- **%s**' % title)
            out.append('  依据:%s' % basis)
            out.append('  省时估算:%s' % save_est)
            out.append('  可能多漏:%s' % miss_risk)
            out.append('  回退信号:%s' % revert)
    out.append('')
    out.append('## 需要 PO 定的事')
    out.append('')
    po_items = []
    if thin_tiers:
        po_items.append('是否接受「基线不足 5 条的档位暂不判异常」这个默认,还是要一个更小的样本阈值')
    if hits:
        po_items.append('上面「异常」列出的 %d 条要不要逐条追问,还是先当噪声观察' % len(hits))
    if not po_items:
        out.append('这轮没有需要 PO 拍板的事。')
    else:
        for it in po_items:
            out.append('- ' + it)
    out.append('')
    out.append('## 明细')
    out.append('')
    out.append('| 开始 | 任务 | 战役 | 档 | 干活 | 等待 | 工具调用 | 工具等待 | 测试等待 | 浏览器 | 缓存读M | 追加 |')
    out.append('|---|---|---|---|---|---|---|---|---|---|---|---|')
    for r in sorted(win, key=lambda r: r['start']):
        out.append('| %s | %s | %s | %s | %.1f | %.1f | %d | %.1f | %.1f | %d | %.1f | %d |' % (
            r['start'], r['description'], r['campaign'][:16], r['tier'], r['active_min'], r['idle_min'], r['tool_calls'],
            r['tool_wait_min'], r['test_wait_min'], r['browser_calls'], r['cache_read_m'], r['followups']))
    return out


def review(rows, since, until, include_all, write, today_str):
    lines = build_review(rows, since, until, include_all)
    text = '\n'.join(lines) + '\n'
    sys.stdout.write(text)
    if write:
        out_path = os.path.join('docs', 'metrics', 'review-%s.md' % today_str)
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with open(out_path, 'w', encoding='utf-8') as fh:
            fh.write(text)
        print('已写入 %s' % out_path, file=sys.stderr)


def resolve_records_dir(a):
    if a.records_dir:
        return os.path.expanduser(a.records_dir)
    project = DEFAULT_PROJECT if not a.project else '~/.claude/projects/' + a.project.strip('/') + '/'
    return os.path.expanduser(project)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--collect', action='store_true')
    ap.add_argument('--review', action='store_true')
    ap.add_argument('--since', default='')
    ap.add_argument('--until', default='')
    ap.add_argument('--last-days', type=int, default=0)
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--out-dir', default='')
    ap.add_argument('--write', action='store_true', help='--review 专用:同时把内容写到 docs/metrics/review-<日期>.md')
    ap.add_argument('--project', default='', help='记录目录名(~/.claude/projects/ 下的那一层),默认主项目')
    ap.add_argument('--cards-root', default=DEFAULT_CARDS_ROOT,
                    help='读任务卡(取档位)的仓库根目录,默认本脚本所在的工作树(从主工作树跑即读主树);主要供自证用例用')
    ap.add_argument('--records-dir', default='', help='直接指定记录根目录(跳过 ~/.claude/projects/ 前缀假设);主要供自证用例与调试用')
    a = ap.parse_args()
    if a.collect == a.review:
        ap.error('--collect 与 --review 二选一')
    records_dir = resolve_records_dir(a)
    today = datetime.date.today()
    if a.review:
        if a.last_days:
            since = (today - datetime.timedelta(days=a.last_days - 1)).isoformat()
        else:
            since = a.since or (today - datetime.timedelta(days=1)).isoformat()
        until = a.until or today.isoformat()
        review(collect(records_dir, '', a.cards_root), since, until, a.all, a.write, today.isoformat())
    else:
        rows = collect(records_dir, a.since, a.cards_root)
        if a.out_dir:
            write_rows(rows, a.out_dir)
        else:
            w = csv.DictWriter(sys.stdout, fieldnames=COLUMNS)
            w.writeheader()
            w.writerows(rows)


if __name__ == '__main__':
    main()
