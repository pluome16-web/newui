import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { silentFailureSection } from '../scripts/release-notes-ops.mjs';
import { NON_BUILD } from '../scripts/buildScope.mjs';
import { regionFrom } from './sliceAt';

// 交接文档的防漂守卫 —— **也是全仓唯一一处读交接文档的守卫**(2026-09-11 战役 T09 · G1 并表)。
//
// 交接文档最典型的死法不是"写错了",是**写完就不再更新** —— 半年后新人照着它做,
// 一半的命令不存在、新加的命令一个字没提,而没有任何东西会响。
//
// ── 为什么并成一张表(PRD `docs/prd/2026-09-11-guard-merge-g1g2g3.md` §3.1)────────
// 此前 13 个测试各自读这份文档、各自写锚点,「§3 漏了会静默失效」一节被切了 7 次。
// 实测:把 §3 标题里「漏了会」改成「漏掉会」—— 一个**没有任何消费方依赖**的改动 —— 红 6 个测试块;
// 而真正会让发布说明生成器失明的改法(动「静默失效」),只有 1 块在管。
// 现在:**每个小节的锚点只在 `SECTIONS` 里写一次**,§3 直接用生成器自己的切法;
// 每一条要守的原文是 `FACTS` 的一行,各自一条 test,报错点名是哪一行、来自哪个功能。
//
// ── 小节切不出来时:只红一条,其余跳过 ─────────────────────────────────────────
// 锚点丢了,依赖它的每一行都会失去目标。若让它们各自红一遍,就回到「改一个字红一片」;
// 若让它们切出空串继续跑,负向断言会恒绿(`test/sliceAt.ts` 顶部那条)。所以:
// 小节在加载时切一次、失败只记原因不抛;**每个小节一条前置测试负责红**,
// 依赖它的行标成 skip 并写明「见哪条前置」。整套仍然是红的,只是只红在根因上。
//
// 新功能要在交接文档里留一步「人必须记得做的事」时:在 `FACTS` 加一行,`from` 写功能测试的名字,
// 并在那个功能测试里留一句指针注释 —— 这件事有人守、在哪守。

const DOC = 'docs/handover-deployment.md';
const doc = readFileSync(DOC, 'utf8');
const scripts = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).scripts as Record<string, string>);

// ── ① 小节:锚点全文件只写这一次 ──────────────────────────────────────────────
/** `parent`:从上级小节里再切(上级必须在表里排在前面)。上级切不出来时,本节不另报红,只指向上级。 */
interface Section { cut: (d: string, parent?: string) => string; parent?: string; min?: number; note?: string }

/** 在一段文字里找以 `prefix` 开头的那一行;找不到就炸(与 regionFrom 同一判据)。 */
function lineStartingWith(text: string, prefix: string, label: string): string {
  const line = text.split('\n').find((l) => l.startsWith(prefix));
  assert.ok(line, `${label}:找不到以「${prefix}」开头的那一行 —— 守卫已失去目标`);
  return line!;
}

const SECTIONS: Record<string, Section> = {
  // §3 用**发布说明生成器自己的切法** —— 它是这个标题唯一的生产消费方(`scripts/release-notes-ops.mjs`)。
  '§3': {
    cut: (d) => {
      const s = silentFailureSection(d);
      assert.ok(s, '发布说明生成器(scripts/release-notes-ops.mjs 的 SECTION_HEADING)在交接文档里切不出「§3 漏了会静默失效」—— '
        + '发布说明第五栏「一次性运维动作」从此恒为「判不了」;本表所有 §3 的行同时失去目标');
      return s!;
    },
    min: 500,
  },
  '§3.白名单': { parent: '§3', cut: (_d, p) => regionFrom(p!, '### ⚠️ EliteHubz 上线:白名单切换', '\n### ', 'G1 白名单那一节') },
  '§4': { cut: (d) => regionFrom(d, '## 4. 命令分类', '## 5.', 'G1 §4 命令分类'), min: 500 },
  '§5': {
    cut: (d) => regionFrom(d, '## 5. 诚实交底', '## 6.', 'G1 §5 诚实交底'),
    min: 300,
    note: '「还没有的运维基建」这一节不见了 —— 交接文档不交底,等于把坑留给下一个人',
  },
  '§6.法币行': { cut: (d) => lineStartingWith(regionFrom(d, '## 6. 上线前必须换掉的桩', '## 7.', 'G1 §6 桩清单'), '| 法币收单', 'G1 §6 法币收单那一行') },
  '换钥': { cut: (d) => regionFrom(d, '### ⚠️ EliteHubz 换签名密钥', '\n### ', 'G1 换钥流程'), min: 800 },
  '逃生口': { cut: (d) => regionFrom(d, '### 部署脚本的两个逃生口', '⚠️ **拿打包产物部署', 'G1 逃生口那一节') },
  // 原口径原样保留(ledgerJournal 迁来):从第一次出现「账户归属键」起切 4000 字。
  '归属键': {
    cut: (d) => {
      const i = d.indexOf('账户归属键');
      assert.ok(i > 0, '交接文档里「账户归属键」那一节没了 —— 生产就没人知道要人工建');
      return d.slice(i, i + 4000);
    },
  },
  '全文': { cut: (d) => d },
  // 带「勘误」的段落要放过(留痕必须允许原样引用被推翻的旧说法,纪律 ②ʸ)。
  // **按 `<br>` 一起切,不能只按换行切**:markdown 表格一整行是一个单元格,勘误与命令同在一行,
  // 只按 `\n` 切的话整行被滤掉,往那一行里塞任何错误命令都看不见(authHardening 迁来时的原注)。
  '全文去勘误': { cut: (d) => d.split(/\n|<br\s*\/?>/).filter((seg) => !seg.includes('勘误')).join('\n') },
};

/**
 * 加载时切一次;失败只记原因,由各节的前置测试负责红。
 * 下级小节的上级切不出来时记 `blockedBy` —— 同一个根因只在根上红一次
 * (实测:不做这一步,改 §3 标题会红两条,§3 与白名单那一节各一条)。
 */
const CUT: Record<string, { text?: string; error?: string; blockedBy?: string }> = {};
for (const [name, s] of Object.entries(SECTIONS)) {
  const up = s.parent ? CUT[s.parent] : undefined;
  if (s.parent && !up?.text) {
    CUT[name] = { error: `上级小节「${s.parent}」切不出来`, blockedBy: up?.blockedBy ?? s.parent };
    continue;
  }
  try {
    const text = s.cut(doc, up?.text);
    CUT[name] = text.length >= (s.min ?? 0)
      ? { text }
      : { error: s.note ?? `小节「${name}」只切出 ${text.length} 字(下限 ${s.min})—— 像是被清空或锚点漂了` };
  } catch (e) {
    CUT[name] = { error: (e as Error).message };
  }
}
const sec = (name: string): string => CUT[name].text!;
/** 依赖的小节切不出来时,这一条跳过并指向根因(整套仍由前置测试打红)。 */
const skipIfCut = (...names: string[]) => {
  const bad = names.find((n) => !CUT[n] || CUT[n].error);
  if (!bad) return false;
  const root = CUT[bad]?.blockedBy ?? bad;
  return `小节「${bad}」切不出来 —— 根因见「前置 · 小节「${root}」」那一条`;
};

// ── ② 登记表:一行一个事实 ────────────────────────────────────────────────────
interface Fact {
  id: string;
  sec: string;
  has?: string;
  match?: RegExp;
  not?: RegExp;
  why: string;
  /** 这件事原来钉在哪个功能测试里(那边留了指针注释) */
  from: string;
}

const EH_ALLOW = [
  'fly logs', 'ip=', 'ELITEHUBZ_ALLOWED_IPS', '至少一次真实回调', '故意', 'ip_not_allowed',
  '发布说明', 'egress-ip allocate', 'APP_EGRESS_IP', '对方确认', '漏了会怎样',
] as const;
const EH_KEY_STEPS = [
  ['填副', '不填就没有过渡期,必须双方同秒切'],
  ['对方切', '不确认对方切完就往下走,清副时旧钥失效、对方全部 907'],
  ['主副对调', '不对调的话我方出站还在用旧钥,而出站只认主密钥'],
  ['清副', '不清的话旧钥永久有效,换钥等于没换'],
] as const;

const FACTS: Fact[] = [
  { id: 'G1-01', sec: '全文去勘误', not: /fly secrets set TRUSTED_PROXY/, from: 'authHardening「TRUSTED_PROXY 写在 fly.toml 的 [env] 里」',
    why: '交接文档还在教运维用 fly secrets 设它 —— 而它现在跟着 fly.toml 走,照做会多出一份重复' },
  { id: 'G1-02', sec: '§3', has: 'scripts/changelog-completeness.mjs', from: 'changelogCompleteness ⑦',
    why: '交接文档 §3 没写这道提交前检查怎么装 —— 没装的表现是零信号,回到纯靠纪律' },
  { id: 'G1-03', sec: '§3', match: /commit-msg/, from: 'changelogCompleteness ⑦',
    why: '§3 没写这道检查装在哪个 git 钩子上' },
  { id: 'G1-04', sec: '全文', match: /DEPLOY_ALLOW_DIRTY/, from: 'deployCleanTree「新增的 env 项写进了交接文档」',
    why: '交接文档里没有 DEPLOY_ALLOW_DIRTY —— 运维遇到时不知道有这个口子' },
  // deployPipeline 与 venueMaterialize ⑦ 各钉过一次(`materialize-venues.ts` / `materialize-venues`),同一节同一件事,保留强的那条
  { id: 'G1-05', sec: '§3', has: 'materialize-venues.ts', from: 'deployPipeline「真实交接文档里 §3 还点着 materialize-venues 的名」+ venueMaterialize ⑦',
    why: '§3 不再点物化脚本的名 —— 漏跑的形态是「配过返水的租户一分不发」,且返水/打码切换前那一步会从发布说明里消失' },
  ...EH_KEY_STEPS.map(([step, why], i): Fact => ({
    id: `G1-${String(6 + i).padStart(2, '0')}`, sec: '换钥', has: step, from: 'ehRefreshTokenClockKeys「换钥流程写进了交接文档」',
    why: `换钥流程缺「${step}」这一步 —— ${why}`,
  })),
  { id: 'G1-10', sec: '换钥', match: /漏了会怎样/, from: 'ehRefreshTokenClockKeys「换钥流程写进了交接文档」',
    why: '换钥那一节没有「漏了会怎样」列 —— 只写步骤的话,跳步没有任何代价提示' },
  { id: 'G1-11', sec: '换钥', match: /apiKeySecondary|副签名密钥/, from: 'ehRefreshTokenClockKeys「换钥流程写进了交接文档」',
    why: '换钥流程没说清改的是后台哪一格' },
  ...EH_ALLOW.map((must, i): Fact => ({
    id: `G1-${String(12 + i).padStart(2, '0')}`, sec: '§3.白名单', has: must, from: 'elitehubzIpWatch「交接文档 §3 有 EliteHubz 上线:白名单切换节」',
    why: `交接文档「EliteHubz 上线:白名单切换」节缺「${must}」`,
  })),
  { id: 'G1-23', sec: '§6.法币行', match: /SGPay/, from: 'fiatDepositSignals FP-11',
    why: '桩清单法币收单那一行没提 SGPay,新人仍会以为法币收单整个没接' },
  { id: 'G1-24', sec: '§6.法币行', not: /接商之后还要补接线/, from: 'fiatDepositSignals FP-11',
    why: '旧说法回来了(方向是「说得比实际少」,照它做规划会重做一遍)' },
  { id: 'G1-25', sec: '全文', match: /SGPay 法币充值:租户一次性配置/, from: 'fiatDepositSignals FP-11',
    why: '一次性动作里的 SGPay 条目不见了' },
  { id: 'G1-26', sec: '全文', match: /ChainToken_one_payout_per_network/, from: 'fundsHardening「每条链至多一个出款代币」',
    why: '交接文档里没有这条部分唯一索引的执行步骤 —— db push 不会替你建它,没人会去建' },
  { id: 'G1-27', sec: '归属键', match: /三段式/, from: 'ledgerJournal「加非空列要三段式」',
    why: '没写明三段式 —— 照抄两段式会打断生产(旧代码建账全部被数据库拒绝)' },
  { id: 'G1-28', sec: '归属键', match: /SET NOT NULL/, from: 'ledgerJournal「加非空列要三段式」',
    why: '没给收紧那一步的 SQL' },
  { id: 'G1-29', sec: '全文', match: /CREATE UNIQUE INDEX IF NOT EXISTS "User_playerNo_key"/, from: 'playerNo ⑧',
    why: '没写建玩家编号唯一索引的原文命令 —— 漏了的形态是约束根本不存在且零报错' },
  { id: 'G1-30', sec: '全文', match: /SELECT indexname FROM pg_indexes/, from: 'playerNo ⑧',
    why: '没给「怎么确认索引真建上了」的核对命令' },
  { id: 'G1-31', sec: '全文', match: /npm run playerno:backfill/, from: 'playerNo ⑧',
    why: '玩家编号回填命令没进一次性动作清单' },
  { id: 'G1-32', sec: '§3', match: /ln -sf \.\.\/\.\.\/scripts\/commit-msg-checks\.mjs \.git\/hooks\/commit-msg/, from: 'stagedImportsResolve ⑭',
    why: '§3 的安装命令不是装统一入口' },
  { id: 'G1-33', sec: '§3', not: /ln -sf \.\.\/\.\.\/scripts\/changelog-completeness\.mjs/, from: 'stagedImportsResolve ⑭',
    why: '§3 还留着只装第一道的旧命令 —— 照它装会漏第二道' },
  { id: 'G1-34', sec: '§3', has: 'scripts/staged-imports-resolve.mjs', from: 'stagedImportsResolve ⑭',
    why: '§3 没说第二道提交前检查拦什么' },
  { id: 'G1-35', sec: '§4', has: '`check:imports`', from: 'stagedImportsResolve ⑭',
    why: '§4 命令表里没有 check:imports 的分类' },
  { id: 'G1-36', sec: '§5', match: /数据库备份/, from: 'handover(本文件)',
    why: '「还没有的运维基建」没列数据库备份 —— 它现在完全没有,是上线前第一优先' },
  { id: 'G1-37', sec: '§3', has: 'geoip:import', from: 'handover(本文件)',
    why: '一次性清单漏了 geoip:import —— 不导入归属地恒为空,市场分层因子静默不生效' },
  { id: 'G1-38', sec: '§3', has: 'profile-backfill', from: 'handover(本文件)',
    why: '一次性清单漏了 profile-backfill —— 不回填用户画像全是错档' },
  { id: 'G1-39', sec: '§3', has: 'seed', from: 'handover(本文件)',
    why: '一次性清单漏了 seed —— 没有平台超管进不去后台' },
];

// ── 前置:表与小节 ────────────────────────────────────────────────────────────
test('前置 · 登记表没塌:不少于 39 行、编号不重复、每行的小节都登记过、每行恰好一种断言', () => {
  assert.ok(FACTS.length >= 39, `FACTS 只有 ${FACTS.length} 行(并表时是 39)—— 表被清了或被截断,守卫在空转`);
  assert.equal(new Set(FACTS.map((f) => f.id)).size, FACTS.length, '编号重复 —— 报错会点错行');
  for (const f of FACTS) {
    assert.ok(SECTIONS[f.sec], `${f.id} 指向未登记的小节「${f.sec}」`);
    assert.equal([f.has, f.match, f.not].filter((x) => x !== undefined).length, 1, `${f.id} 必须恰好有 has / match / not 之一`);
  }
});

for (const name of Object.keys(SECTIONS)) {
  const blocked = CUT[name].blockedBy;
  test(`前置 · 小节「${name}」切得出来`, { skip: blocked ? `上级小节「${blocked}」切不出来,根因只在那一条上报` : false }, () => {
    assert.ok(!CUT[name].error, CUT[name].error);
  });
}

// ── ③ 每行一条 ────────────────────────────────────────────────────────────────
for (const f of FACTS) {
  const what = f.has !== undefined ? `含「${f.has}」` : f.match ? `匹配 ${f.match}` : `不许出现 ${f.not}`;
  test(`${f.id} · 交接文档「${f.sec}」${what} · 来自 ${f.from}`, { skip: skipIfCut(f.sec) }, () => {
    const s = sec(f.sec);
    const msg = `${f.id}(来自 ${f.from}):${f.why}`;
    if (f.has !== undefined) assert.ok(s.includes(f.has), msg);
    else if (f.match) assert.match(s, f.match, msg);
    else assert.doesNotMatch(s, f.not!, msg);
  });
}

// ── ④ 结构事实(不是「某段原文」,各一条)────────────────────────────────────
test('结构 · §3 按生成器的切法不少于 50 行(来自 deployPipeline)', { skip: skipIfCut('§3') }, () => {
  const n = sec('§3').split('\n').length;
  assert.ok(n >= 50, `§3 只切出 ${n} 行 —— 生成器的切分锚点漂了,发布说明第五栏会漏报`);
});

test('结构 · §3 没越界切进 §4(来自 deployPipeline)', { skip: skipIfCut('§3') }, () => {
  // §4「命令分类」列着全部 npm 脚本:切进来的话生成器判据当场退化成「新增了 scripts 文件就报」
  assert.ok(!sec('§3').includes('## 4.'), '§3 切到了 §4 里面 —— 生成器的判据会被命令分类表撑成全命中');
});

test('结构 · 白名单那一节的步骤表不少于 8 行(来自 elitehubzIpWatch)', { skip: skipIfCut('§3.白名单') }, () => {
  const rows = sec('§3.白名单').split('\n').filter((l) => /^\| \*\*?\d+/.test(l) || /^\| \d+/.test(l));
  assert.ok(rows.length >= 8, `步骤表只有 ${rows.length} 行 —— 入站 5 步 + 出站 3 步至少 8 行`);
});

test('结构 · 白名单每一步都写了「漏了会怎样」(来自 elitehubzIpWatch)', { skip: skipIfCut('§3.白名单') }, () => {
  const rows = sec('§3.白名单').split('\n').filter((l) => /^\| \*\*?\d+/.test(l) || /^\| \d+/.test(l));
  for (const r of rows) {
    const cells = r.split('|').map((c) => c.trim()).filter(Boolean);
    assert.ok(cells.length >= 3 && cells[cells.length - 1].length >= 10, `这一步没写「漏了会怎样」:${r.slice(0, 60)}`);
  }
});

test('结构 · 账户归属键:「置非空」排在「发代码」之后(来自 ledgerJournal)', { skip: skipIfCut('归属键') }, () => {
  // 反过来就是会打断生产的顺序:SQL 先收紧、旧代码还在跑,每次建账都被数据库拒绝
  const s = sec('归属键');
  const deployAt = s.indexOf('把代码发出去');
  const tightenAt = s.indexOf('ALTER COLUMN "ownerKey" SET NOT NULL');
  assert.ok(deployAt > 0 && tightenAt > deployAt, '「置非空」排在「发代码」之前 —— 那正是会打断生产的顺序');
});

// ── ⑤ 动态族:清单来自代码,逐项展开 ──────────────────────────────────────────
test('交接文档:每个 npm 脚本都被分类过(加了脚本不写说明 = 这里红)', { skip: skipIfCut('§4') }, () => {
  // 加脚本不写说明 = 这条红,逼一次显式决定:它是一次性的、常驻的、周期性的,还是危险的?
  assert.ok(scripts.length >= 15, `只扫到 ${scripts.length} 个脚本 —— 守卫可能没扫到目标,先确认再说通过`);
  const missing = scripts.filter((s) => !sec('§4').includes(`\`${s}\``));
  assert.deepEqual(missing, [],
    `以下 npm 脚本没在交接文档的命令表里分类:${missing.join(', ')}\n`
    + '  → 请在 docs/handover-deployment.md §4 补一行,写清它是「一次性 / 常驻 / 周期性 / 危险 / 开发」。\n'
    + '  漏一个的后果是:接手的人不知道它该不该跑、什么时候跑,而这类命令漏跑通常是静默失效。');
});

test('交接文档:幽灵命令(表里写了但 package.json 已删)', { skip: skipIfCut('§4') }, () => {
  // 只查形如 `xxx:yyy` 或已知脚本名的反引号项,避免误伤正文里的代码片段
  const cited = [...sec('§4').matchAll(/`([a-z][a-z0-9]*(?::[a-z0-9]+)+)`/g)].map((m) => m[1]);
  const ghosts = [...new Set(cited)].filter((c) => !scripts.includes(c));
  assert.deepEqual(ghosts, [],
    `交接文档里写着这些命令,但 package.json 已经没有了:${ghosts.join(', ')} —— 指着不存在的命令比不写更糟`);
});

test('交接文档:每个常驻进程都被写进来了(新增守护进程不写 = 这里红)', () => {
  // 常驻进程漏写的后果与"漏跑一次性脚本"同类,而且更糟:没人守护 → 崩了没人知道。
  // 扫链 worker 就曾崩溃 2 天无人发现,充值全停。
  const eco = readFileSync('ecosystem.config.js', 'utf8');
  const apps = [...eco.matchAll(/name:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(apps.length >= 2, `只扫到 ${apps.length} 个进程 —— 守卫可能没扫到目标`);
  const missing = apps.filter((a) => !doc.includes(a));
  assert.deepEqual(missing, [],
    `以下常驻进程没在交接文档里出现:${missing.join(', ')} —— 接手的人不知道要把它挂进守护`);
});

test('交接文档:形如「一次性运维动作」的脚本必须进 §3,不能只躺在 §4 的表里', { skip: skipIfCut('§3') }, () => {
  // §4 是"这个命令是什么",§3 是"不跑会怎样"。**只进 §4 等于没提醒** ——
  // 接手的人会把它当成一个可选工具,而不是一步必做的初始化。
  // 命名里带 import/backfill/setup/seed 的,几乎都是这一类。
  const once = sec('§3');
  const opsLike = scripts.filter((s) => /(?:^|[:_-])(import|backfill|setup|seed)$/.test(s) || /^seed$/.test(s));
  const missing = opsLike.filter((s) => !once.includes(s.split(':').pop()!) && !once.includes(s));
  assert.deepEqual(missing, [],
    `这些看起来是「一次性运维动作」的脚本没进 §3:${missing.join(', ')}\n`
    + '  → 要么在 §3 补一行「不跑会怎样」,要么(如果它真不是初始化步骤)改个不带 '
    + 'import/backfill/setup/seed 的名字。');
});

test('交接文档:逃生口那份「只警告」清单与 NON_BUILD 逐条同步(来自 deployCleanTree)', { skip: skipIfCut('逃生口') }, () => {
  // 那份清单是**手抄**的 —— 抄一份必然漂。改了代码没改文档,运维照着旧清单判断「这次会不会被拦」。
  // **必须切到那一节里去比**:整篇到处都提到 `design-system/` 之类的名字,全文 includes 的话删掉一项照样绿。
  assert.ok(NON_BUILD.length >= 10, '前置断言:NON_BUILD 塌了,下面逐条比对就是空转');
  for (const e of NON_BUILD) {
    assert.ok(sec('逃生口').includes(`\`${e.prefix}\``),
      `交接文档「只警告」清单里没有 \`${e.prefix}\` —— 运维会以为脏了它会被拦`);
  }
});
