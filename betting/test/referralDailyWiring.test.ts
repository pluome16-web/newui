import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

// 全民推广按天佣金的**接线守卫**(PRD `docs/prd/2026-09-17-referral-turnover-commission.md`)。
// 判定口径的行为断言在 `test/referralDailySpec.test.ts`;真库上的结果在 `scripts/e2e-referral-daily.ts`。
// 这里只钉「写对的函数真的接在该接的地方」(纪律 ②⁗),每个落点各一条(纪律 ②⁷)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('① 定时任务 `referral-daily` 真的挂在调度器上,跑的是按天结算入口', () => {
  const sched = code(read('src/lib/scheduler.ts'));
  const job = regionFrom(sched, "key: 'referral-daily'", '},', '调度器 · referral-daily');
  assert.match(job, /run: \(now\) => settleReferralDailyAll\(now\)/, '任务登记了,但没接上按天结算入口');
  assert.match(job, /intervalMs: HOUR/, '不是每小时跑 —— 补 3 天的骨架依赖每小时重跑');
});

test('② 起算时刻只由服务端写:zod 不收它,写入只在首次合格保存时发生', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  const zod = regionFrom(route, 'referralRateLevels: z.', 'referralMinClaimCents: z.', '租户配置 zod · 推广新键');
  assert.doesNotMatch(zod, /referralTurnoverSince/, 'zod 收了起算时刻 —— 运营 / 任意请求可以把起算往前拨,把之前的下注算进佣金');
  assert.match(route, /typeof loyalty\.referralTurnoverSince !== 'string' && anyRate\(referralRateConfigFrom\(loyalty\)\)/,
    '起算条件不是「还没起算 + 至少一个比例 > 0」');
  assert.match(route, /loyalty\.referralTurnoverSince = referralStartedAt;/, '起算时刻没写进配置');
  assert.match(route, /action: 'tenant\.referral_turnover\.started'/, '起算没留审计');
});

test('③ 结算窗口:整天早于起算不结,起算当天从起算时刻开始', () => {
  // 2026-09-17(PRD `switch-off-no-backfill`):原来这里钉的是手写的 `start = max(since, dayStart)` 一段窗口。
  // 推广开关关闭时段也要切掉之后,「起算时刻」与「关闭记录」交给同一个纯函数 `openSegments` 算多段 ——
  // 判据不变(整天早于起算不结 · 起算当天从起算时刻开始),行为断言搬到 `test/switchOffSpec.test.ts` ⑥,
  // 这里只钉起算时刻真的传进了切段函数(传 null 的话保存之前的下注会被算进去)。
  const daily = code(read('src/lib/referralDaily.ts'));
  const day = regionFrom(daily, 'export async function settleReferralDay(', 'async function settleReferrerDay', '按天结算 · 窗口');
  assert.match(day, /openSegments\(dayStart, dayEnd, since, /, '起算时刻没进切段 —— 保存之前的下注会被算进去');
  assert.match(day, /if \(segments\.length === 0\) return out;/, '整天早于起算的日期也在结');
  assert.match(day, /aggregateDailyTurnover\(tenant, segments, resolve\)/, '汇总没用这个窗口');
});

test('④ 有效下线:按「当天结束之前到账」的充值合计判,重跑结论不变', () => {
  const daily = code(read('src/lib/referralDaily.ts'));
  assert.match(daily, /status: 'CREDITED', creditedAt: \{ lt: dayEnd \}/, '有效判定没按当天结束取数 —— 同一天重跑会因为之后的充值改变结论');
  assert.match(daily, /_sum: \{ creditedUsdCents: true \}/, '有效判定不是按到账美元金额合计');
  assert.match(daily, /effective: \(deposited\.get\(id\) \?\? 0n\) >= minDeposit/, '门槛比较不是 ≥ X');
});

test('⑤ 进桶口径沿用返水排除名单(PO 1A),不看返水是否定价', () => {
  const daily = code(read('src/lib/referralDaily.ts'));
  const resolve = regionFrom(daily, 'const resolve = async', 'const buckets = await', '按天结算 · 进桶');
  assert.match(resolve, /if \(isRebateExcluded\(block, gameCode\)\) return null;/, '推广没沿用返水排除名单');
  assert.doesNotMatch(resolve, /venueRateConfig|mode === 'daily'/, '推广进桶判了返水定价 —— 没配返水的场馆会一分佣金都没有');
});

test('⑥ 一个推广人一天一个事务:锁 → 锁内查已结 → 入账 → 写行,入账被挡就整笔回滚', () => {
  const daily = code(read('src/lib/referralDaily.ts'));
  const tx = regionFrom(daily, 'async function settleReferrerDay', 'export async function settleReferralDaily(', '按天结算 · 事务');
  const lock = tx.indexOf('refday:');
  const done = tx.indexOf('if (done) return { wrote: false');
  const accrue = tx.indexOf('await accrueClaimable(tx, {');
  const rows = tx.indexOf('referralDailyEarning.createMany');
  assert.ok(lock > 0 && done > lock, '没有先加锁再查已结');
  assert.ok(accrue > done && rows > accrue, '入账与写行不在锁内查已结之后');
  assert.match(tx, /idempotencyKey: keys\.referralDaily\(a\.referrerId, a\.dateKey, CUR\)/, '入账幂等键不是「推广人 × 结算日 × 币种」');
  assert.match(tx, /if \(!res\.granted\) throw new ReferralDailyError\(/, '入账被幂等键挡下时没有抛出 —— 行会写进去而钱没到');
});

test('⑦ 失败有信号:逐项失败进 itemErrors,租户失败进 tenantErrors,判据登记在 DEGRADED_OF', () => {
  const daily = code(read('src/lib/referralDaily.ts'));
  assert.match(daily, /if \(fail\) fail\.noteItem\(e\); else throw e;/, '推广人那一层的失败没记数');
  assert.match(daily, /try \{\s*const r = await settleReferralDaily\(t\.id, now, fail\);[\s\S]{0,120}\} catch \(e\) \{ fail\.note\(e\); \}/, '租户那一层的失败没记数');
  const degraded = code(read('src/lib/cronDegraded.ts'));
  assert.match(degraded, /'referral-daily': \(s\) => \{/, '降级判据没登记');
});

test('⑧ 结算后到的退款:冲正按原注那一天查金额 > 0 的按天行,计数进留痕,不动佣金', () => {
  const rev = code(read('src/lib/roundReversal.ts'));
  const branch = regionFrom(rev, 'referral: async () => {', 'rebate: async () => {', '冲正 · 推广那一样');
  assert.match(branch, /refereeId: plan\.userId, dateKey: s\.dateKey, amountCents: \{ gt: 0n \}/, '判「已结」的条件不对');
  assert.match(branch, /out\.referralLateAfterDailySettle \+= 1;/, '没计数');
  assert.doesNotMatch(branch, /referralDailyEarning\.(update|delete)/, '按天佣金被冲正改动了 —— PO 5A 定的是不追回');
  assert.match(rev, /out\.referralLateAfterDailySettle === 0\) return;/, '留痕的「全为 0 不写」没把推广那一项算进去 —— 只有推广迟到时一条都不写');
});

// ⚠️ 原「src/lib/lottery.ts」(六合彩整期冲正)那个调用点已随该功能整体下线(2026-09-22)
// 一并删除 —— 五个降到四个。
test('⑨ 冲正的四个调用点都传了原注那一天(返水被跳过的路径也要传)', () => {
  const sites: [string, RegExp][] = [
    ['src/lib/pendingRounds.ts', /referral: \{[\s\S]{0,300}?dateKey,\s*\}/],
    ['src/lib/cryptogameRecon.ts', /referral: \{[\s\S]{0,400}?dateKey: orphanDateKey,/],
    ['src/integrations/cryptogame/wallet.ts', /referral: \{[\s\S]{0,400}?dateKey: rbDateKey,/],
    ['src/integrations/elitehubz/wallet.ts', /referral: \{[\s\S]{0,300}?dateKey: ctx\.dateKey,/],
  ];
  for (const [f, re] of sites) assert.match(code(read(f)), re, `${f} 的冲正计划里推广那一样没传原注那一天`);
});

test('⑩ 旧逐局订阅者不许回来', () => {
  const subs = code(read('src/lib/promoSubscribers.ts'));
  assert.doesNotMatch(subs, /name: 'referral-commission'/, '旧的逐局返佣订阅者又注册回来了 —— 同一笔投注会被逐局与按天各算一次');
});

test('⑪ 返水规则页与推广设置页的超额提示调同一个判定,都带推广合计', () => {
  const rebate = code(read('src/app/admin/rebate-rules/RebateRulesClient.tsx'));
  assert.match(rebate, /rebateOverMargin\(\{[^}]*referralPerWan: referralRateSumFor\(referralRates, v\.key, v\.categoryKey\) \}\)/, '返水页的判定没带推广合计');
  assert.match(rebate, /\{marginOverText\(verdict\)\}/, '返水页红标文案不是共用那一句');
  assert.match(code(read('src/app/admin/rebate-rules/page.tsx')), /referralRates=\{referralRateConfig\(tenant\)\}/, '返水页没拿到推广比例');
  const form = code(read('src/app/admin/referrals/ReferralSettingsForm.tsx'));
  assert.match(form, /rebateOverMargin\(\{[\s\S]{0,200}?referralPerWan: referralRateSumFor\(rates, v\.key, v\.categoryKey\),/, '推广设置页的判定没带推广合计');
  assert.match(form, /\{marginOverText\(s\.verdict\)\}/, '推广设置页红标文案不是共用那一句');
});

test('⑫ 删大类时清掉按大类记的推广比例', () => {
  const plan = code(read('src/lib/categoryDeletePlanSpec.ts'));
  assert.match(plan, /\{ path: `\$\{REFERRAL_CATEGORY_RATE_PATH\}\.\$\{catKey\}`, venueKey: catKey \}/, '删分类预演没列出推广的大类比例');
  const exec = code(read('src/lib/categoryDelete.ts'));
  assert.match(exec, /delete loyalty\.referralRateByCategory\[k\];/, '删分类执行没清推广的大类比例');
});

test('⑬ 玩家页:规则调整中不列比例、说清旧佣金照领', () => {
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  const block = regionFrom(page, "data.ruleState === 'adjusting' ? (", ') : data.ratesByCategory.length > 0', '玩家页 · 规则调整中');
  assert.match(block, /推广佣金规则调整中/, '调整中没说');
  assert.match(block, /可照常领取/, '没说旧佣金照常能领');
  assert.match(code(read('src/app/api/account/referrals/route.ts')), /ruleState: referralRuleState\(tenant\)/, '接口没给规则状态');
});

// ── 实机核对查出的四处文案(2026-09-17,PO 在 :3000 上逐页核对)。逐落点各一条(纪律 ②⁷)。──

test('⑭ 返水规则页 · 未填利润空间的提示不许说「不产生佣金」(PO 定 1A:未填照常计佣)', () => {
  const src = code(read('src/app/admin/rebate-rules/RebateRulesClient.tsx'));
  const alert = regionFrom(src, '{marginCounts.unset > 0 && (', ')}', '返水规则页 · 未填汇总');
  assert.doesNotMatch(alert, /不会产生佣金|不产生佣金|不计佣/, '未填提示又说成「不产生佣金」—— 与 1A 相反,运营会以为要先填完才有佣金');
  assert.match(alert, /照常计返水与推广佣金/, '未填提示没说清「照常计佣」');
});

test('⑮ 返水规则页 · 超额提示与公式要说出推广比例(判定本来就含推广)', () => {
  const src = code(read('src/app/admin/rebate-rules/RebateRulesClient.tsx'));
  const alert = regionFrom(src, '{marginCounts.over > 0 && (', ')}', '返水规则页 · 超额汇总');
  assert.match(alert, /返水与推广佣金合计超过/, '超额标题只说返水 —— 运营只调返水消不掉红');
  assert.match(alert, /description="超额 = \(返水最高档 \+ 推广各级比例合计\)/, '超额公式漏了推广比例');
});

test('⑯ 返佣设置 · 保存提示按「有没有任一比例」分支,和服务端起算条件同一个函数', () => {
  const src = code(read('src/app/admin/referrals/ReferralSettingsForm.tsx'));
  // 2026-09-19(T13b):保存提示改走共用的 `notifyTenantSave`(它还要处理「放松项已转审批」那一支),
  // 锚点跟着换;**断言意图一个字没改** —— 两支文案都还在,且「从现在起计佣」仍挂在 anyRate 上。
  const toast = regionFrom(src, 'notifyTenantSave(json.data, initial.since', ');', '返佣设置 · 保存提示');
  assert.match(toast, /anyRate\(rates\) \? '已保存 —— 从现在起按下线有效投注计佣'/, '「从现在起计佣」没挂在 anyRate 上 —— 一个比例都没填也会这么说');
  assert.match(toast, /新规则尚未开始/, '没填比例的那一支没说「尚未开始」');
});

test('⑰ 推广返佣页 · 新旧分界不许写死日期(分界是各租户首次合格保存的时刻)', () => {
  const src = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  assert.doesNotMatch(src, /20\d\d-\d\d 之前/, '写死了「某年某月之前」—— 晚于那个月才保存的租户这句就是错的');
  assert.equal((src.match(/新规则生效前/g) ?? []).length >= 2, true, '汇总说明与旧规则明细说明两处都要说「新规则生效前」');
});

test('⑱ 返佣设置 · 比例按百分比填、列头说清是「有效投注」(PO 2026-09-17:与返水页同一个填法)', () => {
  const src = code(read('src/app/admin/referrals/ReferralSettingsForm.tsx'));
  const col = regionFrom(src, 'const levelCols', '}));', '返佣设置 · 比例列定义');
  assert.match(col, /title: `\$\{LEVEL_NAMES\[i\]\} · 有效投注返佣比例`/, '比例列头没说「有效投注」');
  assert.match(src, /max=\{100\} step=\{0\.01\} precision=\{2\} suffix="%"/, '比例输入框不是两位小数的百分比');
  assert.doesNotMatch(src, /prefix="\$" style=\{\{ width: 110 \}\}/, '比例输入框还是美元');
  assert.match(src, /pctToPerWan\(r\[i\] \?\? 0\)/, '保存没走纯层换算');
  assert.match(src, /perWanToPct\(v\[i\]\)/, '回显没走纯层换算');
  const w = Number((col.match(/有效投注返佣比例`, key: `l\$\{i\}`, width: (\d+)/) ?? [])[1]);
  assert.ok(w >= 190, `比例列宽 ${w} < 190 —— 1350 屏上列头会折成两行(实测需 190)`);
});

test('⑲ 推广返佣页 · 明细表比例列头说「有效投注」、显示百分比,且列宽放得下表头', () => {
  const src = code(read('src/app/admin/referrals/ReferralsClient.tsx'));
  const m = src.match(/title: '有效投注返佣比例', dataIndex: 'rateLabel', width: (\d+)/);
  assert.match(code(read('src/lib/adminReferralList.ts')), /rateLabel: perWanPctLabel\(r\.ratePerWanCents\)/, '明细比例没按百分比展示');
  assert.ok(m, '明细表比例列头没说「有效投注」');
  assert.ok(Number(m![1]) >= 160, `明细表比例列宽 ${m![1]} < 160 —— 表头会折行`);
});

test('⑳ 玩家推广页 · 比例卡说清按「有效投注」算、不看输赢(玩家最容易读成按输赢或下注额)', () => {
  // 2026-09-17 PO 定改版:比例从 24 个「N级 有效投注的 X%」胶囊改成独立的「佣金比例」卡(三个大数字 + 例外表)。
  // 原断言钉的是胶囊文案;要守的事没变 —— 玩家一眼知道比例乘的是有效投注,所以改钉卡片开头那句说明。
  const src = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  const table = regionFrom(src, 'function RateTable(', 'export function ReferralClient', '玩家页 · 佣金比例卡');
  assert.match(table, /按好友每天的<b style=\{INK\}>有效投注<\/b>计,不看输赢/, '玩家页比例卡没说「有效投注」');
  assert.doesNotMatch(src, /10,000/, '玩家页还有「每 $10,000」的比例写法');
  assert.match(code(read('src/app/api/account/referrals/route.ts')), /perWanPctLabel\(boostedPerWan\(v, boostBps\)\)/, '玩家接口比例没按百分比展示');
});

test('⑳′ 玩家推广页 · 比例单独成卡、每个分类各占一行不合并;算例走纯层', () => {
  // 勘误(2026-09-17 当日,PO 指出):第一版把分类比例聚合成「默认一组(三个大数字)+ 比例不同的例外」,
  // 而各分类比例后台本来就可以各配各的 —— 聚合会把「大多数分类的比例」说成「你的比例」。
  // 这里钉「接口给几个分类就渲染几行」:按比例分组 / 挑默认的写法一出现就红。
  const src = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  const linkCard = regionFrom(src, '<Card title="我的推广链接">', '</Card>', '玩家页 · 推广链接卡');
  assert.doesNotMatch(linkCard, /ratesByCategory|venueRates|RateTable/, '比例又回到了推广链接卡里');
  assert.match(src, /\{!paused && \(data\.ruleState === 'adjusting' \|\| data\.ratesByCategory\.length > 0\) && \(\s*<Card title="佣金比例"/, '佣金比例卡没挂在「未暂停」与「有比例或调整中」下面');
  const table = regionFrom(src, 'function RateTable(', 'export function ReferralClient', '玩家页 · 佣金比例卡');
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端原型把「各级」从表格列改成顶上的层级切换,
  // RateRow 收的是「当前选中那一级」(`level`)而不是列数 `n`;「每个分类 / 每个单独设定的场馆各占一格、不合并」这条判据不变。
  assert.match(table, /\{categories\.map\(\(r\) => <RateRow key=\{r\.key\} row=\{r\} level=\{level\} \/>\)\}/, '分类没有逐个各占一行');
  assert.match(table, /\{venues\.map\(\(r\) => <RateRow key=\{r\.key\} row=\{r\} level=\{level\} venue \/>\)\}/, '单独设定的场馆没有逐个各占一行');
  assert.doesNotMatch(src, /\breferralRateDisplay\(|\bbasePerWan\b|\bbaseCount\b|\bexceptions\b/, '又出现了「默认一组 + 例外」的聚合写法');
  assert.match(table, /const example = referralRateExample\(categories\)/, '算例没走纯层');
  assert.match(code(read('src/lib/referralRateDisplaySpec.ts')), /cents: exampleCommissionCents\(row\.perWan\[0\]\)/, '算例没走与结算同一个函数');
  assert.match(code(read('src/app/api/account/referrals/route.ts')), /perWan: perWanOf\(rates\.byCategory\[c\.key\]\)/, '接口没给大类的万分比整数 —— 算例只能拿展示串算');
});

test('㉑ 返水规则页 · 超额汇总不许再说「上限」(安全比例已删,直接和利润空间比)', () => {
  const src = code(read('src/app/admin/rebate-rules/RebateRulesClient.tsx'));
  const alert = regionFrom(src, '{marginCounts.over > 0 && (', ')}', '返水规则页 · 超额汇总');
  assert.doesNotMatch(alert, /上限/, '超额汇总还在说「上限」—— 已经没有上限了,比的就是利润空间');
});
