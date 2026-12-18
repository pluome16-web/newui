import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settlementAttention, disputeTransitionOk } from '../src/lib/cryptogameSettlement';
import { providerGamesAvailable, isInstanceMode } from '../src/lib/deploymentMode';

// 2026-08-07 三方批:待办角标 / 争议标志 / 自建模式出站封闭。
// 三组都是「有能力但没人看得见/点得到」的形态,所以每组都钉两个方向。

// ── 待办计数:该亮的亮,**正常的不许亮** ──────────────────────────────────
const NOW = new Date('2026-08-07T00:00:00Z');
const empty = { staleDays: 0, overdueUnfrozen: [] as string[], daily: [], monthly: [] };

test('一切正常时角标为 0(一页里只要常亮一个数,整页就没人看了)', () => {
  assert.equal(settlementAttention(empty, NOW), 0);
});

test('拉取中断 ≥2 天要亮;1 天不亮(每小时任务本来就会自愈)', () => {
  assert.equal(settlementAttention({ ...empty, staleDays: 1 }, NOW), 0);
  assert.equal(settlementAttention({ ...empty, staleDays: 2 }, NOW), 1);
});

test('对方该定版没定版:有几天算几个', () => {
  assert.equal(settlementAttention({ ...empty, overdueUnfrozen: ['2026-08-01', '2026-08-02'] }, NOW), 2);
});

test('**处置过的违约不再计数**,没处置的要算', () => {
  const un = { diffFlag: 'UNRESOLVABLE', tamperCount: 1, resolvedAt: null };
  const done = { diffFlag: 'UNRESOLVABLE', tamperCount: 1, resolvedAt: new Date() };
  assert.equal(settlementAttention({ ...empty, daily: [un] }, NOW), 1);
  assert.equal(settlementAttention({ ...empty, daily: [done] }, NOW), 0, '处置完还亮 = 角标永远亮 = 等于没有角标');
});

test('**曾违约但当前比对已自愈**,仍然要算(红旗自愈不等于事情处理完了)', () => {
  assert.equal(settlementAttention({ ...empty, daily: [{ diffFlag: 'CLEAN', tamperCount: 2, resolvedAt: null }] }, NOW), 1);
});

test('已签核挂超过 15 天没付款要提醒;刚签的不提醒', () => {
  const old = { status: 'CONFIRMED', confirmedAt: new Date('2026-07-01T00:00:00Z'), disputeState: 'NONE' };
  const fresh = { status: 'CONFIRMED', confirmedAt: new Date('2026-08-05T00:00:00Z'), disputeState: 'NONE' };
  assert.equal(settlementAttention({ ...empty, monthly: [old] }, NOW), 1);
  assert.equal(settlementAttention({ ...empty, monthly: [fresh] }, NOW), 0);
});

test('争议中 / 暂缓付款要亮;已解决不亮', () => {
  const m = (disputeState: string) => ({ status: 'DRAFT', confirmedAt: null, disputeState });
  assert.equal(settlementAttention({ ...empty, monthly: [m('OPEN')] }, NOW), 1);
  assert.equal(settlementAttention({ ...empty, monthly: [m('HOLD')] }, NOW), 1);
  assert.equal(settlementAttention({ ...empty, monthly: [m('RESOLVED')] }, NOW), 0);
});

// ── 争议标志:只进不退 ────────────────────────────────────────────────────
test('**争议不许回到「无争议」** —— 曾有争议是要留下的事实', () => {
  assert.equal(disputeTransitionOk('OPEN', 'NONE'), false);
  assert.equal(disputeTransitionOk('RESOLVED', 'NONE'), false);
  assert.equal(disputeTransitionOk('HOLD', 'RESOLVED'), true, '解除要用 RESOLVED,不是抹掉');
  assert.equal(disputeTransitionOk('OPEN', 'HOLD'), true);
  assert.equal(disputeTransitionOk('OPEN', 'OPEN'), false, '同态重复没有意义');
});

test('**「暂缓付款」必须真的挡住标记已打款**,否则它只是个装饰', () => {
  const src = readFileSync('src/lib/cryptogameSettlement.ts', 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.match(src, /next === 'PAID' && row\.disputeState === 'HOLD'/, '闸不在了');
  assert.match(src, /要打款请先解除暂缓/, '拒绝时必须说清楚为什么,否则运营只看到一句「操作失败」');
});

// ── 自建模式:出站方向必须封 ──────────────────────────────────────────────
test('自建模式下三方游戏不可用;默认(中心托管)可用', () => {
  assert.equal(providerGamesAvailable({ DEPLOYMENT_MODE: 'instance' } as unknown as NodeJS.ProcessEnv), false);
  assert.equal(providerGamesAvailable({} as unknown as NodeJS.ProcessEnv), true);
  assert.equal(isInstanceMode({ DEPLOYMENT_MODE: 'instance' } as unknown as NodeJS.ProcessEnv), true);
});

test('**目录与启动两处都要判**(只封回调 = 玩家点得进去、下注才断)', () => {
  const cat = readFileSync('src/lib/providerGames.ts', 'utf8');
  assert.match(cat, /providerGamesAvailable\(\)\)\s*return \[\]/, '目录侧没封:大厅/分类厅/上架面板会照常列出三方游戏');
  const launch = readFileSync('src/integrations/launch.ts', 'utf8');
  assert.match(launch, /providerGamesAvailable\(\)/, '启动侧没封:旧书签能绕过大厅直接打启动地址');
});

test('**每处共用同一个判定**,不许再各写一遍字符串比较', () => {
  const files = [
    'src/lib/providerGames.ts', 'src/integrations/launch.ts',
    // 2026-08-14:部署形态判定搬进了纯层(有单测);2026-09-04 直连 PP 退役后那个文件
    // 只剩 EliteHubz 试玩通道,改名成 `ehDemoSpec.ts`,同批删掉了 PP 钱包回调路由那一条。
    // 守卫**跟着换落点**,不是放宽 —— 「判定单源」这条意图一个字没变。
    'src/lib/ehDemoSpec.ts',
    'src/app/api/integrations/cryptogame/wallet/[action]/route.ts',
    'src/app/api/integrations/elitehubz/wallet/[action]/route.ts',
  ];
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /DEPLOYMENT_MODE\s*===\s*'instance'/, `${f} 又自己比字符串了 —— 判定要单源`);
    assert.match(s, /providerGamesAvailable/, `${f} 没接判定`);
  }
});

// ── 对外身份:两处破绽不许回来 ────────────────────────────────────────────
test('**游戏 iframe 必须设 Referer 策略**(否则游戏方能数出平台下有几个品牌)', () => {
  // 2026-09-04:iframe 从启动页搬进了 `GameFrame`(为了把一次性的 gameURL 冻住),
  // 判据一个字没变、换了落点。**同时钉住启动页不许再直接写 iframe** ——
  // 否则将来有人在页面里"顺手加回一个",这条策略就只守着一个没人用的组件。
  const frame = readFileSync('src/components/games/GameFrame.tsx', 'utf8');
  assert.match(frame, /referrerPolicy="no-referrer"/);
  const page = readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8');
  assert.doesNotMatch(page, /<iframe/, '启动页又直接写了 iframe —— Referer 策略与地址冻结都会绕过去');
});

test('**回给游戏方的是全局唯一 id,不是用户名**(用户名只在租户内唯一)', () => {
  // 原来的载体是直连 PP 的钱包回调路由(2026-09-04 随那家退役删除),判据一个字没变、换了落点:
  // 用用户名当对外身份,两个品牌的同名玩家会被游戏方当成一个人。
  const s = readFileSync('src/app/api/integrations/cryptogame/wallet/[action]/route.ts', 'utf8');
  assert.doesNotMatch(s, /playerId: [\w.]*\.username/, '两个品牌的同名玩家会被游戏方当成一个人');
  assert.doesNotMatch(s, /userId: [\w.]*\.username/, '同上');
});

// ── 试玩/演示类总闸:默认关 ───────────────────────────────────────────────
test('**试玩通道默认关,要显式打开**(开着 = 玩家在真站点里以为在真玩,余额不动)', () => {
  // 这条原来钉的是「内置 PP 演示厅」的两道闸(那家 2026-09-04 整家退役,演示厅一并删除)。
  // **判据与形状一个字没变**,现在钉在同一套形状的第二个消费方 EliteHubz 试玩通道上:
  // 总闸仍要求**恰好是 1** —— 放宽成「非空即可」的话,运维在 .env 里留个 `=0` 就把它打开了。
  const spec = readFileSync('src/lib/ehDemoSpec.ts', 'utf8');
  assert.match(spec, /ELITEHUBZ_DEMO \?\? ''\)\.trim\(\) !== '1'/, '总闸放宽了');
  // 两道闸必须是「且」。改成「或」= 后台那个「一键切回真钱」永远关不掉(证伪实测过)。
  assert.match(spec, /effective = serverAllows && adminOn/, '两道闸必须同时成立才算开');
  // 消费方真的读的是合并后的结果,而不是又自己判了一遍 env。
  const client = readFileSync('src/integrations/elitehubz/client.ts', 'utf8');
  assert.doesNotMatch(client, /process\.env\.ELITEHUBZ_DEMO/, '判定要单源,适配器里不许再判一遍');
  assert.match(client, /ehDemoStateNow\(\)\)\.effective/, '适配器必须读合并后的最终状态');
});

// ── 部署清单:代码读的每个变量都要在样例文件里 ──────────────────────────────
test('**代码读的 CRYPTOGAME_* 变量必须都在 .env.example**(不在清单里 = 没人知道它存在)', () => {
  const env = readFileSync('.env.example', 'utf8');
  const src = ['src/lib/cryptogameOrders.ts', 'src/lib/cryptogameRecon.ts', 'src/integrations/cryptogame/signing.ts',
    'src/integrations/cryptogame/wallet.ts', 'src/app/api/integrations/cryptogame/wallet/[action]/route.ts']
    .map((f) => readFileSync(f, 'utf8')).join('\n');
  const used = [...src.matchAll(/process\.env\.(CRYPTOGAME_[A-Z_]+)/g)].map((m) => m[1]);
  assert.ok(used.length >= 3, `前置断言:没扫到足够的变量(只有 ${used.length} 个),扫描面塌了`);
  for (const k of new Set(used)) {
    assert.ok(new RegExp(`^${k}=`, 'm').test(env), `${k} 没在 .env.example 里 —— 新部署的人不会知道它存在`);
  }
});

// ── 撞交易号:判定收成一处 + 守卫改成扫目录 ────────────────────────────────
import { txRefConflictVerdict } from '../src/lib/walletConflict';
import { readdirSync } from 'node:fs';

test('**查不到就是别人用过 —— 必须拒绝**(无条件当成功 = 玩家白嫖一注且账目全平)', () => {
  assert.equal(txRefConflictVerdict(null), 'other');
  assert.equal(txRefConflictVerdict({ id: 'x' }), 'own');
});

test('**每个钱包的每个撞号分支都走共用判定**(扫目录,不是手写文件名单)', () => {
  // 手写名单的代价:2026-08-07 盘点查出守卫只扫了其中一家,而 cryptogame 才是范本。
  // 改成扫目录之后,下一家钱包一落地就自动进扫描面。
  const dirs = readdirSync('src/integrations', { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => `src/integrations/${d.name}/wallet.ts`);
  const wallets = dirs.filter((f) => { try { readFileSync(f); return true; } catch { return false; } });
  assert.ok(wallets.length >= 2, `前置断言:只扫到 ${wallets.length} 个钱包,扫描面塌了`);
  for (const f of wallets) {
    const src = readFileSync(f, 'utf8');
    const branches = (src.match(/code === 'P2002'/g) ?? []).length;
    assert.ok(branches >= 3, `${f} 只有 ${branches} 个撞号分支,少于预期`);
    const verdicts = (src.match(/txRefConflictVerdict\(/g) ?? []).length;
    assert.equal(verdicts, branches, `${f}:${branches} 个撞号分支只有 ${verdicts} 处走判定 —— 有分支在裸判`);
    assert.doesNotMatch(src, /code === 'P2002'\)\s*\{\s*return/, `${f} 有分支撞了直接返回成功`);
  }
});

// ── 实机验收当场抓到的两处(2026-08-07)────────────────────────────────────
test('**按钮文案不许正好两个汉字**(antd 会自动插空格,实机显示成「重 拉」)', () => {
  const s = readFileSync('src/app/platform/provider-settlement/ProviderSettlementClient.tsx', 'utf8');
  const btns = [...s.matchAll(/<Button[\s\S]*?>([^<>{}]+)<\/Button>/g)].map((m) => m[1].trim());
  assert.ok(btns.length >= 3, `前置断言:只扫到 ${btns.length} 个按钮,扫描面塌了`);
  for (const t of btns) {
    assert.ok(!/^[一-龥]{2}$/.test(t), `按钮「${t}」正好两个汉字,antd 会渲染成「${t[0]} ${t[1]}」`);
  }
});

test('**已打款的月份不再给「暂缓付款」**(点了没有实际效果的按钮比没有更糟)', () => {
  const s = readFileSync('src/app/platform/provider-settlement/ProviderSettlementClient.tsx', 'utf8');
  // 正则别用 [^>]*:按钮属性里有箭头函数 `() =>`,里面就带 `>`,会提前截断
  // (第一版就是这么红在正确的代码上的 —— 守卫写完必须立刻证伪)。
  assert.match(s, /r\.status !== 'PAID' &&[\s\S]{0,120}?暂缓付款/, '已打款仍能标暂缓 —— 钱付完了标暂缓没有意义');
});
