import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 服务状况页要回答的问题是「**它现在起没起,起不来怎么办**」(2026-09-02 用户提)。
//
// 改之前:中心化形态下,「本租户充值扫描」那一行的命令被写成 `(由平台扫链服务承载)`,
// 前端再用 `command.startsWith('(')` 把它过滤掉 —— 于是租户在这一页
// **连扫链命令都看不到**。而实例重启后心跳没起来时,运营正是在这一页找
// 「怎么把它起回来」。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/[^\n]*/g, '');
const LIB = strip(readFileSync('src/lib/serviceHealth.ts', 'utf8'));
const PAGE = readFileSync('src/app/admin/services/ServicesClient.tsx', 'utf8');

test('「谁来跑」是独立字段,不再编码在命令字符串里', () => {
  // 把语义藏进字符串,再靠 `startsWith('(')` 反推 —— 那种写法一改文案就失效,
  // 而且失效的表现是「命令消失」,不是报错。
  assert.match(LIB, /runBy: 'tenant' \| 'platform' \| 'none';/, 'Service 没有 runBy 字段');
  assert.ok(!/startsWith\('\('\)/.test(strip(PAGE)), '前端还在从命令字符串反推「能不能跑」');
  assert.ok(!/'\(由平台/.test(LIB), '命令里又塞回了「(由平台…)」这种占位串');
});

test('扫链命令一律给出,不论谁来跑', () => {
  // 中心化形态下也要给 —— 知道它是什么,与知道该不该自己去起,是两件事。
  // 2026-09-12:命令由 `npm run watch:chain` 改名为 `npm run worker`(PO 定,见 scripts/worker.mjs 头注释)。
  // 钉的性质没变 —— 「命令一律给出」;变的只是它此刻叫什么。
  assert.match(LIB, /command: 'npm run worker', runBy: SELF_HOSTED \? 'tenant' : 'platform'/,
    '充值扫描的命令又变成按形态有无了');
  assert.match(PAGE, /由平台运行/, '页面没有区分「平台跑的」这一组');
  assert.match(PAGE, /命令列在这里只是让你知道它是什么/, '没说清为什么给出一条你不用敲的命令');
});

test('人工打款模式**不给**签名器命令', () => {
  // 这一条与上一条方向相反,但同一个道理:给了就会有人照着去起一个本来就不该跑的东西。
  // 两条一起钉,免得下一个人把「一律给出」推广过头。
  assert.match(LIB, /command: manual \? '' : 'npm run payout:signer'/, 'M1 下又给出了签名器命令');
  assert.match(LIB, /runBy: manual \? 'none' : 'tenant'/, 'M1 没有标成 none');
});

test('命令可复制 —— 运营是要拿去粘到终端里的', () => {
  const seg = PAGE.slice(PAGE.indexOf('const mine ='), PAGE.indexOf('</Card>', PAGE.indexOf('const mine =')));
  assert.ok(seg.length > 300, `前置断言:截出 ${seg.length} 字符,范围不对`);
  assert.equal((seg.match(/copyable=\{\{ text: s\.command \}\}/g) ?? []).length, 2,
    '两组里不是都能复制命令');
});


// ── 定时任务调度循环:租户后台也要有这张卡(2026-09-12 PO 定)────────────────────
// 缘起是一次真事故:平台 worker 停了一整天,玩家返水一分没计提,而**租户打开自己的后台
// 看到的全是绿的** —— 那张卡的 scope 是 'platform',被 `scope === 'tenant'` 那道过滤挡掉了。
// 三条**各自会出错**的事,逐条钉(纪律 ②⁷:合成一条的话,删掉其中一件照样绿)。

test('租户后台拿得到「定时任务调度循环」这张卡 —— 缺口不许复现', () => {
  // 钉「过滤之后有人把它 push 回去」。放回 `all` 里是不够的:中心托管下它的 scope 是
  // 'platform',过滤会再把它挡掉,而那正是事故当时的形态。
  const region = regionFrom(LIB, 'const services = all.filter', 'export interface CronRow', '租户侧服务装配');
  assert.match(region, /services\.push\(jobsLoop\)/,
    '租户侧没有把定时任务调度循环追加进去 —— 平台 worker 停摆时租户后台会全绿,而疼的是他的玩家');
});

test('两个后台各拿各的文案 —— 平台版提任务表,租户版不许提', () => {
  // 租户后台**没有**那张 42 行的任务表(它只在 platform scope 渲染),
  // 把平台版那句「停止则下方任务表整体停摆」搬过去 = 让租户去找一个不存在的东西。
  // 勘误(2026-09-18 T10,D-307):自托管实例的租户页现在也有全量任务表;中心托管下仍只有六合彩一行,
  // 所以「租户版不许提下方任务表」这条判定照旧成立(两种形态共用租户版文案)。
  const body = regionFrom(LIB, 'export async function jobsLoopService', '\nexport ', 'jobsLoopService 函数体');
  const [platformArm, tenantArm] = body.split("    : `${SELF_HOSTED");
  assert.ok(tenantArm && tenantArm.length > 50, `前置断言:没切出租户分支(${tenantArm?.length ?? 0} 字符),锚点不对`);
  assert.match(platformArm, /下方任务表整体停摆/, '平台版不再指向同页下方那张任务表');
  assert.doesNotMatch(tenantArm, /下方任务表/, '租户版又提了「下方任务表」—— 租户后台没有那张表');
  assert.match(tenantArm, /返水计提/, '租户版没说清停了会影响哪块业务 —— 那正是这张卡对租户的唯一用处');
});

test('两个调用点都显式传受众 —— 默认参数不许承重', () => {
  // 默认值是 `INFRA_SCOPE`,而自托管下它是 'tenant':平台后台若走默认,会拿到租户版文案。
  assert.match(LIB, /jobsLoopService\('platform'\)/, '平台侧没有显式传 platform');
  assert.match(LIB, /jobsLoopService\('tenant'\)/, '租户侧没有显式传 tenant');
});
