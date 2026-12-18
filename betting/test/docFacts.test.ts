import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { repoFiles } from './scanFiles';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  COUNT_FACTS, DELIVERED_FACTS, claimsIn, staleClaimsIn, parseNum, isArchive, isExemptLine, ARCHIVES,
} from '../src/lib/docFacts';
import { JOBS } from '../src/lib/scheduler';
import { EVENT_TYPES } from '../src/lib/eventTypes';
import { TENANT_REPORT_VIEWS, PLATFORM_REPORT_VIEWS } from '../src/lib/reportViews';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 主线三的**镜像**守卫:「做了的东西没进文案」。
// 退役守卫管的是反过来那一半(删了的还活在文案里)。两半都装上,文档漂移才有约束。

/** 真值全部来自注册表 —— **这里不许出现任何手写的数字**,否则守卫自己就成了第二份手抄。 */
function apiRouteFiles(): string[] {
  return execFileSync('bash', ['-c', "find src/app/api -name route.ts"], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean);
}
const API_ROUTES = apiRouteFiles();
// ⚠️ **两个入口都要认**(2026-08-30):IP 维度的限流那天收敛成了 `ipRateLimit`,
// 19 个路由从 `persistentRateLimit` 换了名字。只认旧名的话,这个数会从 26 掉到 9 ——
// 而实际覆盖面一格没少。这条正是「改了写入点,先列消费方」那条纪律的标本:
// 换一个函数名,连带三道守卫和一处文档数字全部失准。
const RATE_LIMITED = API_ROUTES.filter((f) => /await (persistentRateLimit|ipRateLimit|rateLimit)\(/.test(readFileSync(join(ROOT, f), 'utf8')));

const TRUE_VALUE: Record<string, number> = {
  apiRoutes: API_ROUTES.length,
  rateLimitedRoutes: RATE_LIMITED.length,
  cronJobs: JOBS.length,
  eventTypes: Object.keys(EVENT_TYPES).length,
  tenantReportViews: TENANT_REPORT_VIEWS.length,
  platformReportViews: PLATFORM_REPORT_VIEWS.length,
};

// 扫描面走**共享**的 `repoFiles()`(已跟踪 ∪ 未跟踪未忽略),不用裸 `git ls-files`。
//
// 2026-09-01 证伪时当场撞到:裸 `git ls-files` 只列**已被跟踪**的文件,于是每一批
// 还没 `git add` 的新文档对本守卫**完全不可见** —— 往 `docs/` 新写一份带过期计数的文件,
// 守卫全绿。这正是纪律 ②ᶻ″ 登记过的那个形态(2026-08-05 因它一次让四道守卫对整批新代码失明),
// 当时四道守卫改用了共享扫描面,**docFacts 漏在了外面**。
// 前置断言在下方(`DOCS.length` 下限),防的是扫描面塌了而全绿。
function trackedFiles(): string[] {
  // `/./` = 不在这里筛,保持与原来 `git ls-files` 一样「先列全部」的语义;
  // 具体筛什么(.md + 常驻盘点页)仍由下方 DOCS 那一行决定,改动面只有扫描来源。
  return repoFiles(/./);
}
// 扫描面 = 活文档(.md) + **常驻盘点页**(2026-08-12 用户拍板纳入)。
//
// 为什么要把那张 HTML 也纳进来:它是「一次看全」的地图,里面同样写着可从注册表数出来的
// 数量(报表视图数、告警类数、权限键数……)。而 `docFacts` 原来只扫 `.md`,
// 于是那些数字漂了**没有任何东西会红** —— 这次全量复核一口气修了 7 处过期计数,
// 全部是这个原因。**地图不是闸,但地图上的数字该被闸住。**
const DOCS = trackedFiles().filter((f) => (f.endsWith('.md') || f.startsWith('docs/inventory/')) && !isArchive(f));

test('每条登记的数量事实都有真值(登记表与真值表不许脱节)', () => {
  for (const f of COUNT_FACTS) {
    assert.ok(TRUE_VALUE[f.key] != null, `${f.key} 没有真值来源 —— 守卫会静默跳过它`);
    assert.ok(TRUE_VALUE[f.key]! > 0, `${f.key} 真值为 0,注册表大概是空的`);
  }
});

test('判定层:中文数字与阿拉伯数字都认,认不出返回 null(不猜)', () => {
  assert.equal(parseNum('八'), 8);
  assert.equal(parseNum('23'), 23);
  assert.equal(parseNum('二十三'), 23);
  assert.equal(parseNum('若干'), null, '认不出就该返回 null —— 猜一个等于凭空造一条主张');
});

test('判定层:同一行里的租户数与平台数**必须分得开**', () => {
  // 这是文档里真实存在的一行(roadmap),一行内同时声称两个数。
  const line = '租户侧 `/admin/reports` 八视图(第八个「渠道效果」交付);**平台侧十视图**(第十个「市场分布」)';
  const tenant = COUNT_FACTS.find((f) => f.key === 'tenantReportViews')!;
  const platform = COUNT_FACTS.find((f) => f.key === 'platformReportViews')!;

  assert.deepEqual(claimsIn(line, tenant).map((c) => c.claimed), [8],
    '租户那一条把平台的数也算进来了(或漏了自己那个)—— 同行两个数分不开,守卫就会在正确的文本上报红');
  assert.deepEqual(claimsIn(line, platform).map((c) => c.claimed), [10],
    '平台那一条串到了租户的数');
});

test('判定层:「第八个视图」「三个视图」不是总数,不许被当成主张', () => {
  const tenant = COUNT_FACTS.find((f) => f.key === 'tenantReportViews')!;
  assert.deepEqual(claimsIn('租户 `/admin/reports` 报表页第八个视图「渠道效果」', tenant), [],
    '「第八个视图」说的是其中一个视图,不是一共几个 —— 认成总数会永远误报');
  assert.deepEqual(claimsIn('租户后台 `/admin/analytics` 三个视图', tenant), []);
});

test('判定层:豁免必须**就近**判 —— 整行豁免会被同一行里的勘误句吃掉', () => {
  const cron = COUNT_FACTS.find((f) => f.key === 'cronJobs')!;
  // 勘误紧挨着数字 → 是在引用旧说法,豁免
  assert.deepEqual(claimsIn('2026-08-03 勘误:原写 14 个定时任务', cron), []);
  // 数字是活主张,勘误句在行尾说的是**别的事** → 不许豁免。
  // 这是 2026-08-04 真实撞到的形态:整行豁免的话守卫全绿,而 21 早就该是 23。
  const real = '已挂 21 个 job(返水日结/风控巡检);**画像批算已挂**(2026-08-03 勘误:此处原写它还没挂)';
  assert.deepEqual(claimsIn(real, cron).map((c) => c.claimed), [21],
    '同一行里的勘误句把一个仍然活着的过时数字一起豁免了 —— 守卫会在最该红的时候绿');
  assert.ok(isExemptLine('阶段 1 ✅ 已交付(当时 12 型三档分级)'));
});

test('判定层:事件类型数那条不是摆设(库里暂时没人这么写,更要单测喂真句子)', () => {
  const ev = COUNT_FACTS.find((f) => f.key === 'eventTypes')!;
  assert.deepEqual(claimsIn('事件注册表 22 种事件,没有一种是「注册了但没人发」', ev).map((c) => c.claimed), [22]);
  assert.deepEqual(claimsIn('事件类型 22 种,payload 写入前 parse', ev).map((c) => c.claimed), [22]);
});

test('判定层:一行里九项已交付一项没做,不许误伤(相距 ≤24 字且区间内无肯定标记)', () => {
  const f = DELIVERED_FACTS.find((x) => x.key === 'broadcastAttribution')!;
  assert.deepEqual(staleClaimsIn('✅ 群发效果归因已交付;A/B 对照组 ❌ 未做', f), [],
    '同一行里别人的 ❌ 被算到了它头上');
  assert.equal(staleClaimsIn('群发效果归因 ❌ 未做', f).length > 0, true,
    '真的把已交付说成未做,却没红');
});

test('**活文档里的数量主张必须与代码一致**(这条会因为漏改文档而红)', () => {
  const bad: string[] = [];
  let scanned = 0;
  for (const f of DOCS) {
    const text = read(f);
    for (const fact of COUNT_FACTS) {
      for (const c of claimsIn(text, fact)) {
        scanned++;
        if (c.claimed !== TRUE_VALUE[fact.key]) {
          bad.push(`${f}:${c.line} 声称${fact.label} ${c.claimed},实际 ${TRUE_VALUE[fact.key]}（${fact.why}）\n    → ${c.text.slice(0, 110)}`);
        }
      }
    }
  }
  // 前置断言:一条主张都没扫到 = 正则烂掉了,而它会**静默通过**(纪律 #196)。
  assert.ok(scanned >= 4, `只扫到 ${scanned} 条数量主张 —— 正则大概已经匹配不上文档了,这时的「绿」没有意义`);
  assert.deepEqual(bad, [], `文档里的数字与代码对不上：\n${bad.join('\n')}`);
});

test('**已交付的功能必须在活文档里被提到**(交付了但文案只字未提 = 下一个人会重做)', () => {
  const missing: string[] = [];
  for (const fact of DELIVERED_FACTS) {
    const ev = join(ROOT, fact.evidence.file);
    assert.ok(existsSync(ev), `${fact.key} 的证据文件不在了(${fact.evidence.file})—— 要么功能被删了,要么登记表该更新`);
    assert.ok(read(fact.evidence.file).includes(fact.evidence.contains),
      `${fact.key} 的证据字符串不在了 —— 登记表在守一个已经不存在的东西`);
    if (!DOCS.some((f) => read(f).includes(fact.label))) {
      missing.push(`${fact.label}（${fact.why}）`);
    }
  }
  assert.deepEqual(missing, [], `这些功能已经交付,活文档里却一个字都没写：\n  ${missing.join('\n  ')}`);
});

test('**不许把已交付的功能描述成未做**', () => {
  const bad: string[] = [];
  for (const f of DOCS) {
    const text = read(f);
    for (const fact of DELIVERED_FACTS) {
      for (const c of staleClaimsIn(text, fact)) {
        bad.push(`${f}:${c.line} 把「${fact.label}」写成没做（${fact.why}）\n    → ${c.text.slice(0, 110)}`);
      }
    }
  }
  assert.deepEqual(bad, [], `已交付却被标成未做：\n${bad.join('\n')}`);
});

test('报表视图清单只有一份 —— 组件不许再自己写一遍', () => {
  const client = read('src/app/admin/reports/ReportsClient.tsx');
  assert.match(client, /from '@\/lib\/reportViews'/, '组件没从注册表取视图清单');
  // 判据是「组件里不再有自己的清单」,不是「文件里出现过 reportViews」——
  // 后者在 import 行就成立,拷一份回来照样绿(纪律 ②ˣ)。
  const own = client.split('\n').filter((l) => /^\s*\{ value: '/.test(l));
  assert.deepEqual(own, [], `组件里又出现了一份视图清单（${own.length} 行）—— 两份必然漂`);
});

// ── 豁免表不许有死条目(2026-09-01,自外部框架 4.3 收录)────────────────────────
// 豁免是「明示不看」。指着不存在文件的豁免 = 死条目:它守的东西早没了,却永远留在表里,
// 且零信号 —— 与「指着不存在文件的『已测』比『未测』更糟」同形,发生在豁免侧。
// 只查 ARCHIVES(逐文件);前缀豁免(目录)不查 —— 目录暂时为空是合法状态(reviews 刚建时就是)。
test('docFacts.ARCHIVES 里的每个路径都必须真实存在 —— 死豁免要自己响', () => {
  assert.ok(ARCHIVES.length >= 5, `ARCHIVES 只有 ${ARCHIVES.length} 条,列表可能被搬走了`);
  const dead = ARCHIVES.filter((f) => !existsSync(join(ROOT, f)));
  assert.deepEqual(dead, [],
    `豁免表指着不存在的文件:${dead.join(', ')} —— 文件挪走/删除时要同步清这条豁免`);
});


// ── ADR 编号不许重(2026-09-02 第二轮盘点 #10)────────────────────────────────
//
// 实撞:`ADR-45` 有两条(08-31 密钥加密 / 09-02 代币目录)。它不只是不好看 ——
// ADR 是**拍板依据**,而这四个字被代码注释、故障手册、发布说明各自引用着,
// 读的人会翻到错的那一条。
//
// 这是少数**适合装守卫**的文档类问题:重号是纯机械可判的,不是判断题,
// 所以它既不会恒真也不会误报(对比 C-12 那些「每个页面都要在文档里有一行」式的守卫)。
test('decisions.md 里没有重号的 ADR', () => {
  const src = readFileSync('docs/decisions.md', 'utf8');
  // 只数**条目头**(`### ADR-N · 标题`)。`### ADR-N 追加(…)` 是同一条决定的续写,
  // 不是撞号 —— 把它算进来会让这条守卫从第一天就红,而"从第一天就红的守卫"会被人注掉。
  const nums = [...src.matchAll(/^### ADR-(\d+) ·/gm)].map((m) => Number(m[1]));
  assert.ok(nums.length > 20, `只扫到 ${nums.length} 条 ADR —— 扫描面塌了,这条断言在空转`);
  const seen = new Set<number>();
  const dup: number[] = [];
  for (const n of nums) { if (seen.has(n)) dup.push(n); else seen.add(n); }
  assert.deepEqual(dup, [], `ADR 编号重了:${dup.map((n) => `ADR-${n}`).join('、')} —— 引用它时指向不明`);
});
