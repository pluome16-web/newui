import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// EliteHubz 试玩通道的**信号**(2026-09-04 供应商接入面 task-07;盘点 #2)。
//
// 盘点时的形态:`ELITEHUBZ_DEMO` 全仓只有 `elitehubz/client.ts` 一个裸读 env 的读方,后台与服务状况页
// 都不显示、玩家页面没有任何标识 —— 「租户上架 222 款、25 次启动、钱包流水 0」读不出走的是哪条通道。
// 本文件钉四个落点,**逐处各一条**(纪律 ②⁷:合并成「至少有一处」的话删掉一处照样绿):
//   ① 读方只剩判定模块一处;② `/start` 的 `Demo` 喂的是判定的最终值;
//   ③ 玩家启动页有「试玩」标识,且读的是同一个判定;④ 服务状况页那一行存在、且永远不标黄。
// 行为断言(总闸 × 后台开关四组合)在 `ehDemoSpec.test.ts`;这里只钉接线(纪律 ②⁗:纯函数守卫不覆盖接线)。

const read = (p: string) => readFileSync(p, 'utf8');
/** 去注释:块注释整段删,行注释与行尾注释删 —— 注释里解释「以前这里裸读 env」是给下一个人看的,不算命中。 */
const code = (src: string) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//')).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');

const SPEC = 'src/lib/ehDemoSpec.ts';
const IO = 'src/lib/ehDemo.ts';
const CLIENT = 'src/integrations/elitehubz/client.ts';
const PAGE = 'src/app/games/launch/[code]/page.tsx';
const HEALTH = 'src/lib/serviceHealth.ts';

// ── ① 读方只剩一处 ──────────────────────────────────────────────────────────
test('① 判定模块保持纯层:env 只能是参数', () => {
  // 「ELITEHUBZ_DEMO 在 src/ 里只有判定模块在读」已并进 test/singleSiteRegistry.test.ts G2-05(2026-09-11 T09)。
  assert.doesNotMatch(code(read(SPEC)), /process\.env|server-only|from '\.\/prisma'/, '判定模块必须无 IO、无 server-only');
});

// ── ② /start 的 Demo 来自判定 ────────────────────────────────────────────────
test('② elitehubz/client.ts:裸读 env 的 ehDemo() 已删;/start 的 Demo 喂的是 ehDemoStateNow().effective', () => {
  const src = code(read(CLIENT));
  assert.doesNotMatch(src, /function ehDemo\s*\(/, '裸读 env 的 ehDemo() 又回来了');
  const launch = regionFrom(src, 'async launchUrl(args: LaunchArgs)', null, 'EH 启动');
  assert.match(launch, /const demo = \(await ehDemoStateNow\(\)\)\.effective/, '通道必须取判定的最终值(总闸 + 后台开关合并后)');
  assert.match(launch, /Demo:\s*demo\b/, '/start 的 Demo 字段没有接到判定上');
  assert.doesNotMatch(launch, /Demo:\s*(true|false)\b/, '/start 的 Demo 被写死了');
});

test('② IO 层 ehDemoStateNow:读后台开关的库键、把判定交给纯层 —— 一行判定都不许在 IO 层重写', () => {
  const src = code(read(IO));
  const body = regionFrom(src, 'export async function ehDemoStateNow()', null, 'ehDemoStateNow');
  assert.match(body, /EH_DEMO_SWITCH_KEY/, '没有读后台开关的库键');
  assert.match(body, /return ehDemoState\(process\.env, parseAdminSwitch\(/, '判定必须交给 ehDemoState,开关值必须经 parseAdminSwitch');
  assert.doesNotMatch(body, /ELITEHUBZ_DEMO|DEPLOYMENT_MODE/, 'IO 层又在自己判 env 了');
});

// ── ③ 玩家启动页的试玩标识 ──────────────────────────────────────────────────
test('③ 玩家启动页:EliteHubz 走试玩通道时渲染「试玩」标识,词与判定都与 /start 同源', () => {
  const src = read(PAGE);
  assert.match(src, /ehDemoStateNow\(\)/, '启动页没有读通道判定 —— 标识无从谈起');
  assert.match(src, /game\.provider === ELITEHUBZ_PROVIDER && \(await ehDemoStateNow\(\)\)\.effective/,
    '标识的条件必须是「EliteHubz 且试玩通道生效」—— 少了前半会给别家游戏也挂上,少了后半会在真钱通道上挂假标识');
  const chip = regionFrom(src, 'const demoChip = ehDemo ?', ') : undefined;', 'demoChip');
  assert.match(chip, /data-testid="eh-demo-chip"/, '标识元素不见了');
  assert.match(chip, /\{EH_CHANNEL_LABEL\.demo\}/, '标识上的词必须从 EH_CHANNEL_LABEL 取(与服务状况页同源),不许手写');
  assert.match(chip, /var\(--au-tag\)/, '高亮小字要用 --au-tag 令牌');
  assert.doesNotMatch(chip, /#[0-9a-fA-F]{3,8}\b/, '玩家端不写裸十六进制');
  // 真的挂到了游戏头上(chips 槽),而不是声明了没渲染
  const header = regionFrom(src, '<GameHeader', '/>', 'GameHeader');
  assert.match(header, /chips=\{demoChip\}/, '标识声明了但没挂进 GameHeader 的 chips 槽 —— 玩家看不到');
  assert.doesNotMatch(src, /from 'antd'/, '玩家端禁止 antd');
});

// ── ④ 服务状况页那一行 ──────────────────────────────────────────────────────
test('④ 服务状况页:EliteHubz 通道行存在、进了平台视图、两种通道都不标黄', () => {
  const src = code(read(HEALTH));
  const body = regionFrom(src, 'export async function ehChannelService()', 'export async function jobsLoopService', 'ehChannelService');
  assert.match(body, /ehDemoStateNow\(\)/, '通道必须读与 /start 同一个判定');
  // 2026-09-05 task-20:判定搬进纯层 `providerProbeSpec.ehChannelVerdict`(那边喂数据跑,两个方向各有断言),
  // 这里只钉**接线** —— 取数取齐了没有、有没有把结果原样用上(纪律 ②⁗)。
  assert.match(body, /ehChannelVerdict\(\{/, '判定没走纯层 —— 各写一遍的形态是这张卡与拨测卡说的话对不上');
  assert.match(body, /status: v\.status, detail: v\.detail/, '取了判定却没用它的结论');
  // 文案里那两个词与「哪一档」都归纯层,这里只钉**必须把开关那一格喂进去**:
  // 缺了它,这张卡就退回 2026-09-05 那个形态(供应商关着仍写「运行中 · 真钱」)。
  assert.match(body, /state: integration\.state/, '没有把四态喂给判定 —— 这张卡会不读连接开关');
  assert.match(body, /disabledReason: integration\.disabledReason/, '没有把关闭原因喂进去 —— 说不出为什么关');
  assert.match(body, /configured: integration\.configured/, '没有把「配没配齐」喂进去');
  assert.match(body, /launches,/, '没有把近 24h 启动数喂进去');
  assert.match(body, /callbacks,/, '没有把近 24h 钱包回调数喂进去');
  assert.doesNotMatch(body, /'warn'|'down'/, '通道行不许标黄/标红 —— 「试玩」在开发环境是常态,永远黄着的行等于没有信号');
  // 真的进了平台视图的数组(声明了不渲染 = 能力消失)
  // 断言**这一行在平台视图的取数段里**,而不是它恰好排在哪两行之间(2026-09-04 task-09 改):
  // 原来钉的是「ehChannelService() 紧挨着 prisma.tenant.findMany」,于是中间每插一行取数这条就红一次。
  assert.match(regionFrom(src, 'export async function platformServiceHealth', '  const rows = await Promise.all', '平台视图取数段'),
    /ehChannelService\(\)/, '平台视图没有取这一行');
  assert.match(regionFrom(src, 'platform: [APP,', '], tenants:', '平台服务数组'), /ehChannel[,\]]/, '平台视图的服务数组里没有这一行');
});

// ── ⑤⑥ 后台开关(裁决 D-16):读方必须有写方;开关只长在 EliteHubz 那张卡上 ─────────────
// 「读在、写入口不在」正是 CLAUDE.md 禁止合入的假配置面 —— 本单第一版就停在这个形态上,所以钉死。
import { ELITEHUBZ_PROVIDER as SERVER_EH } from '../src/lib/providerGames';
import { ELITEHUBZ_PROVIDER as CLIENT_EH } from '../src/lib/providerConsoleSpec';

const CONSOLE = 'src/lib/providerConsole.ts';
const CLIENT_PAGE = 'src/app/platform/providers/ProvidersClient.tsx';

test('⑤ EH_DEMO_SWITCH_KEY 有写方:src/app/api 下有路由调 setEhDemoChannel,写入口真的落库 + 写审计', () => {
  const routes = repoFiles(/^src\/app\/api\/.*route\.ts$/);
  assert.ok(routes.length > 50, `扫描面塌了:只有 ${routes.length} 个路由`);
  const writers = routes.filter((f) => /setEhDemoChannel\(/.test(code(read(f))));
  assert.ok(writers.length >= 1, 'src/app/api 下没有任何路由在改 EH 试玩后台开关 —— 读方有、写方没有,这是假配置面');
  for (const f of writers) {
    const src = code(read(f));
    assert.match(src, /adminScope\('providers\.manage'\)/, `${f}:改供应商接入的动作必须要 providers.manage`);
    assert.match(src, /if \(!isPlatform\) return jsonError/, `${f}:必须再挡一次 isPlatform(隔离不该全押在权限表)`);
  }
  // 操作层 → 写入口 → 落库 + 审计,三段各钉一条(纯函数守卫不覆盖接线,纪律 ②⁗)
  const console_ = code(read(CONSOLE));
  const wrap = regionFrom(console_, 'export async function setEhDemoChannel(', 'export interface ProviderConfigPatch', 'setEhDemoChannel');
  assert.match(wrap, /provider !== ELITEHUBZ_PROVIDER/, '操作层要把「只有 EliteHubz 有试玩通道」挡住');
  assert.match(wrap, /return setEhDemoAdminOn\(on, operator\)/, '操作层必须交给 ppDemo 的写入口,不许自己碰 SystemState');
  const io = code(read(IO));
  const body = regionFrom(io, 'export async function setEhDemoAdminOn(', null, 'setEhDemoAdminOn');
  assert.match(body, /prisma\.systemState\.upsert\(\{\s*where: \{ key: EH_DEMO_SWITCH_KEY \}/, '写入口没有落到 EH_DEMO_SWITCH_KEY');
  assert.match(body, /writeAudit\(\{/, '这是一个改玩家可见通道的开关,谁动的必须留痕');
  assert.match(body, /action: 'eh_demo\.switch'/, '审计动作名');
  assert.match(body, /effective: next\.effective/, '审计要把「有没有真的生效」一起记下来(总闸关着时点了不生效)');
});

test('⑥ 开关只挂在 EliteHubz 卡片:渲染条件按 provider 键(含 ELITEHUBZ_PROVIDER),不按数组下标;两份常量相等', () => {
  assert.equal(CLIENT_EH, SERVER_EH, '客户端那份 ELITEHUBZ_PROVIDER 与 providerGames 的漂了 —— 开关会挂到别家或消失');
  const src = read(CLIENT_PAGE);
  assert.match(src, /\{card\.provider === ELITEHUBZ_PROVIDER && <EhDemoSwitch \/>\}/, '开关的渲染条件必须是 card.provider === ELITEHUBZ_PROVIDER');
  assert.doesNotMatch(src, /cards\[\d+\]/, '不许按数组下标定位某一家的卡');
  const sw = regionFrom(src, 'function EhDemoSwitch()', 'export function ProvidersClient()', 'EhDemoSwitch');
  assert.match(sw, /EH_DEMO_BLOCKED_TEXT\[state\.blockedReason\]/, '总闸拦下时的说明必须来自判定层,不许这里另写');
  assert.match(sw, /disabled=\{busy \|\| !state\.serverAllows\}/, '总闸没开时开关要锁死');
  assert.match(sw, /EH_CHANNEL_LABEL\.demo/, '通道用词从 EH_CHANNEL_LABEL 取(与玩家页、服务状况页同源)');
  assert.match(sw, /\/api\/platform\/providers\/demo/, '开关要接到写方路由上');
});
