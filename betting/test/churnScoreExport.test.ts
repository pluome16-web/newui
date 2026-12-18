import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONDITION_FIELDS } from '../src/lib/promoRules';
import { parseUserStatus, USER_STATUS_OPTIONS } from '../src/lib/adminUserListSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 流失分的批量出口(PRD `2026-08-03-churn-score-batch.md`)。
//
// 这一批最容易出错的**不是功能,是分寸**:
//  · 把一个未经训练的分包装成「高危/中危」,运营会直接信;
//  · 把 null 当 0,所有没数据的人会被算成最安全(或最危险);
//  · 忘了把它纳入「只写变化行」的判据,分数从此不再更新且零信号。
// 三条都不会报错,所以三条都要钉住。

test('**流失分必须进「只写变化行」的判据** —— 漏了它分数从此不再更新且零信号', () => {
  const src = read('src/lib/profileRefresh.ts');
  // 判据是「那一行 continue 的条件里出现 churn」,不是「文件里出现过 churn」——
  // 后者在 import、类型、注释里都成立(纪律 ②ˣ:字符串还在,指的东西变了)。
  const line = src.split('\n').find((l) => l.includes('continue;') && l.includes('u.valueScore'));
  assert.ok(line, '没找到那条变化判据 —— 解析失效了');
  assert.match(line!, /churn === u\.churnScore/,
    '变化判据里没有流失分:档位没变、只有流失分变了的玩家会被跳过,'
    + '分数从此不再更新,而且没有任何信号(与 valueBandAt 那条「时间戳从此不再刷新」同型)');
});

test('物化与抽屉用**同一个函数**,不是各写一份口径', () => {
  const refresh = read('src/lib/profileRefresh.ts');
  const drawer = read('src/lib/profile360.ts');
  for (const [name, src] of [['刷新任务', refresh], ['360 抽屉', drawer]] as const) {
    assert.match(src, /churnRisk\(\{/, `${name} 没调 churnRisk() —— 又写了一份口径的话两边必然漂`);
  }
  // 时效差异是**设计**,不是缺陷:抽屉实时算、列表读 6h 物化列。
  // 所以这里**不比较两个不同时刻算出来的数**(初稿 PRD 曾把它写成验收标准,做不到)。
  // 勘误(2026-10-04,PRD user-list-funds §3.3):原还钉「列表告诉运营这个分每 6 小时刷新」。列表的「画像」列当日收进
  // 用户详情,列表**不再显示**流失分,那句提示无处可挂 —— 按守卫退休条款 ① 删掉(它断的那句话已不存在)。
  // 详情里是实时算的,不存在「可能旧」;按流失分排序仍读物化列,那是排序口径,不是展示。
});

test('**null 不是 0**:三处行为都要对', () => {
  // ① 取指标值时:noData → null
  const refresh = read('src/lib/profileRefresh.ts');
  assert.match(refresh, /noData/, '算分的输入没有区分「没数据」与 0');

  // ② 圈人求值:null → undefined(条件不满足),不是 0
  const evalSrc = read('src/lib/promoRuleEval.ts');
  const seg = evalSrc.slice(evalSrc.indexOf("case 'player.churnScore'"));
  const caseLine = seg.slice(0, seg.indexOf('\n'));
  assert.match(caseLine, /\?\? undefined/,
    'null 被当成了某个具体值 —— 「churnScore < 50」会把所有没数据的人一网打尽');
  assert.doesNotMatch(caseLine, /\?\?\s*0/, 'null 兜底成 0:把「不知道」当成了「很安全」');

  // ③ 列表排序:null 排最后
  // **先滤掉注释行再断言** —— 2026-08-03 证伪实测:把排序里的 `nulls: 'last'` 拿掉,
  // 守卫照样绿,因为**我自己写的那行注释里引用了这个字符串**
  // (「扫描器分不出主张和对主张的引用」,纪律 ②ʸ,本会话第三次栽在同一形态)。
  // **读侧 2026-08-27 搬到了 `src/lib/adminUserList.ts`**(为了让页面服务端直出首屏 ——
  // 服务端组件不能 HTTP 调自己的接口)。事实没变,位置变了,所以守卫跟着走。
  // ⚠️ 同时钉住「路由不许再自己写一份查询」:两份实现必然漂,而漂掉的形态是
  // 「页面直出的第一屏」和「翻页拉到的」排序不一样,两处代码单看都对。
  const list = read('src/lib/adminUserList.ts')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(list, /nulls: 'last'/,
    '按流失分降序时 Postgres 默认把 null 排最前 —— 「最危险的一屏」会全是没数据的人,而且看起来完全正常');
  // 断言只能盯 **GET 那一段**:同一个文件的 POST 里有一处合法的 `user.findMany`
  // (批量打标签,按 id 取标签)。扫全文件的话守卫红在一段完全正确的代码上 ——
  // 而「红在正确的代码上」比不扫更糟,它会被人关掉(纪律:守卫的匹配写法不是事实)。
  const routeSrc = read('src/app/api/admin/users/route.ts');
  const gi = routeSrc.indexOf('export async function GET');
  assert.ok(gi >= 0, '前置断言:用户接口没有 GET 了 —— 守卫已失去目标');
  const gEnd = routeSrc.indexOf('\nexport ', gi + 1);
  const getSrc = (gEnd > gi ? routeSrc.slice(gi, gEnd) : routeSrc.slice(gi))
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(getSrc, /prisma\.user\.findMany/,
    '接口路由的 GET 又自己写了一份用户列表查询 —— 读侧只能有一份(`lib/adminUserList.ts`)');
  assert.match(getSrc, /listAdminUsers\(/, '接口路由的 GET 没在调读侧单源 —— 守卫会空转');
});

test('**不许分档** —— 未经训练的分不能被包装成一个可信判断', () => {
  const files = ['src/app/admin/users/UsersManager.tsx', 'src/app/api/admin/users/route.ts', 'src/lib/profileRefresh.ts'];
  const banned = ['高危', '中危', '低危', '极危'];
  for (const f of files) {
    const src = read(f);
    for (const w of banned) {
      // 注释里解释「不许分档」时会提到这些词,所以只查**渲染出去的字面量**:
      // 带引号或在 JSX 文本里。注释行先滤掉。
      const lines = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'));
      const hit = lines.find((l) => l.includes(`'${w}`) || l.includes(`"${w}`) || l.includes(`>${w}`));
      assert.equal(hit, undefined,
        `${f} 里把流失分分档成「${w}」—— 这个分未经真实历史训练,分档会让它看起来像个模型。`
        + '「一个假装成模型的东西比一条诚实的规则危险得多」');
    }
  }
  // 勘误(2026-10-04):原钉在用户列表上;流失分只剩用户详情一处显示,按守卫退休条款 ① 改钉那一处(那句话本来就在详情里)。
  assert.match(read('src/app/admin/users/Profile360Drawer.tsx'), /尚未用真实历史训练/,
    '用户详情没写明这个分未经训练');
});

test('圈人白名单加了流失分,而 riskBand **仍然不在**', () => {
  assert.ok(CONDITION_FIELDS.includes('player.churnScore' as never), '圈人条件里没有流失分,挽留活动圈不到人');
  assert.ok(!CONDITION_FIELDS.includes('player.riskBand' as never),
    'riskBand 进了条件白名单 —— 那是「按风险画像定向发营销」,红线');

  // **红线边界必须写在代码里**,不只在 PRD 里:下一个人是先看到这份白名单的。
  //
  // 2026-08-05 这条红过一次,而且红得对:白名单搬去了零依赖叶子模块 `promoFields.ts`
  //(客户端组件要引用它,原来那个文件的依赖链上有 node:crypto,打包会失败)。
  // 守卫按旧文件切片,切到了完全无关的代码上 —— **目标搬家时它会喊**,而不是静默通过。
  // 这就是前置断言的回报,与报表视图清单那次搬家同型。
  const src = read('src/lib/promoFields.ts');
  const at = src.indexOf("'player.churnScore'");
  assert.ok(at > 0, '守卫扫错了:叶子模块里没找到流失分字段 —— 白名单大概又搬家了');
  const seg = src.slice(Math.max(0, at - 1200), at);
  assert.match(seg, /riskBand/, '加流失分的地方没有解释它与 riskBand 的区别 —— 会被读成红线松了');
  assert.match(seg, /流失/, '没说清这是「要不要走」而不是「危不危险」');
});

test('求值层真的能取到这个字段(白名单写了、上下文没取 = 恒不满足)', () => {
  // 这正是 #221 那类缺陷:准入面开了,求值面拿不到值,于是条件恒不满足、零命中、零信号。
  const ctx = read('src/lib/promoPlayerContext.ts');
  assert.match(ctx, /churnScore: true/, '取数 SELECT 里没有 churnScore');
  assert.match(ctx, /churnScore: u\.churnScore/, '取到了但没放进上下文');
  assert.match(read('src/lib/promoRuleEval.ts'), /case 'player\.churnScore'/, '求值层没有这个分支');
});

test('schema:列 + 索引都在(按分排序没索引会全表排序)', () => {
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /churnScore\s+Int\?/, '列没了');
  assert.match(schema, /churnScoreAt\s+DateTime\?/, '时间戳列没了 —— 运营看不出这个分多旧');
  assert.match(schema, /@@index\(\[tenantId, churnScore\]\)/,
    '缺索引 —— 按分排序 + 分页会全表排序(先例:@@index([tenantId, valueBand]))');
});

test('合规留痕:白名单加了带「风险」字样的字段,compliance 要有记录', () => {
  const c = read('docs/compliance.md');
  assert.match(c, /churnScore/, 'compliance.md 没有这次的留痕');
  assert.match(c, /riskBand/, '留痕里没写清它与红线那条的区别');
});

// ── ⚠️ 这两条原本钉的是「流失分 ≥」筛选,而那个框 2026-08-29 让位给了「状态」──────
// 筛选没了,**教训不能跟着没**:那次实机缺陷的形状是「一个认不出来的参数值
// 把列表静默筛空,而不报错」——新的状态筛选踩的是同一个坑的另一半。
// 所以这两条改成钉新的解析口径,并把原缺陷的记述原样留着(它是判据的由来)。
test('**认不出来的筛选值 = 不筛**(2026-08-03 实机缺陷的教训,已转移到状态筛选)', () => {
  // 原缺陷:把一个玩家的流失分置空,他从**不带任何筛选**的用户列表里消失了。
  // 根因是 `Number(null) === 0` 而 0 是那个参数的合法值 ——「没传」与「传了 0」同形,
  // 于是 `churnScore >= 0` 被无条件挂上,所有 null 的人被静默过滤。
  // 上线首日绝大多数人都是 null,表现就是「用户管理页几乎是空的,且不报错」。
  //
  // 状态筛选不会踩 `Number(null)`,却会踩它的**兄弟**:传一个不在枚举里的值
  // (前端拼错 / 手工构造 URL / 旧书签带着已删的档位),`where: { status: 'XXX' }`
  // 命中 0 行,列表空着不报错 —— 运营分不出「没有这种人」和「筛坏了」。
  for (const v of [null, undefined, '', '  ', 'all']) {
    assert.equal(parseUserStatus(v), null, `「${String(v)}」应当被当成「没选」`);
  }
  // 认不出来的一律当没筛,**绝不当「筛一个不存在的档」**。
  for (const v of ['XXX', 'closed', 'BANNED', 'active', '0', 'ACTIVE;DROP']) {
    assert.equal(parseUserStatus(v), null, `「${v}」不在白名单里,应当被当成「没选」而不是照着筛`);
  }
  // 白名单里的原样返回。
  assert.equal(parseUserStatus('ACTIVE'), 'ACTIVE');
  assert.equal(parseUserStatus('SUSPENDED'), 'SUSPENDED');
});

test('下拉选项与判定同一份,且不给「已关闭」这个永远筛不出东西的档', () => {
  // `UserStatus` 枚举里有 `CLOSED`,但**全仓零写入路径** —— 产品里没有「注销账号」
  // 这个动作(用户 2026-08-29 确认不做)。给这个选项的话,运营选了得到空列表,
  // 分不出是「没有这种人」还是「筛坏了」,还会以为产品有这个功能。
  const values = USER_STATUS_OPTIONS.map((o) => o.value);
  assert.deepEqual(values, ['all', 'ACTIVE', 'SUSPENDED'], '状态下拉的档位变了');
  assert.ok(!values.includes('CLOSED'), '下拉给了「已关闭」—— 那个状态没有任何写入路径');
  // 除「全部」外,每个选项都必须能被判定认出来 —— 否则就是个点了没反应的档。
  for (const v of values.filter((x) => x !== 'all')) {
    assert.ok(parseUserStatus(v) !== null, `下拉里有「${v}」但判定认不出来 —— 选了会变成「不筛」`);
  }
  // 文案用玩家自己那一套,与 StatusBadge 的映射一致(SUSPENDED 被三个枚举共用,三处语义不同)。
  assert.equal(USER_STATUS_OPTIONS.find((o) => o.value === 'SUSPENDED')?.label, '已封禁');
});

test('路由用的是这个口径,不是又写了一遍(纯函数守卫不覆盖接线,纪律 ②⁗)', () => {
  const src = read('src/app/api/admin/users/route.ts')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(src, /parseUserStatus\(params\.get\('status'\)\)/, '路由没调这个纯函数');
  // 读侧不许再兜一遍「all/非法」—— 兜两遍的形态是有人改了其中一处口径,
  // 而另一处还按旧的兜着,两边都"看起来对"。
  const list = read('src/lib/adminUserList.ts');
  assert.doesNotMatch(list, /status !== 'all'/, '读侧又兜了一遍 all —— 口径应当只有解析层一处');
});
