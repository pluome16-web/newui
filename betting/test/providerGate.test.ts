import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerPlayerFacing, withProviderGate, type ProviderGate } from '../src/lib/providerIntegrationSpec';
import {
  DISABLE_REASONS, MASKED_DISABLE_REASON, visibleToPlayer, maskLabelOf, playableByPlayer, gameStateOf,
} from '../src/lib/gameStateSpec';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { LAUNCH_FAILURE_PLAYER_COPY } from '../src/lib/launchFailureSpec';

// 供应商接入面 task-04(2026-09-04):「这家关了」接进玩家能碰到的两处判定。
// PRD `2026-09-03-provider-integration-console.md` §3.4:**关闭 = 不能开新局;在飞的钱照常结清。**
//
// 口径喂真实数据形状跑(②ˣ);接线用源码守卫钉(②⁗)。两个方向各钉一条(②⁷):
// 玩家读面**必须**过闸 · 后台读面**不许**过闸 —— 合并成一条的话删掉任一方向照样绿。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 剥注释再扫:下面的守卫钉「代码有没有碰 X」,而注释里正写着 X 的名字。 */
const code = (p: string) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const OK_ROW = { enabled: true, upstreamEnabled: true, disabledReason: null, missingSince: null, delistedAt: null };
const disabledGate = (reason: string | null): ProviderGate => ({ state: 'disabled', disabledReason: reason });

// ── 口径 ──────────────────────────────────────────────────────────────────

test('四档原因逐档:「上游维护」整批遮罩,其余三档整批消失(档位来自 DISABLE_REASONS,不是第二份字面量)', () => {
  assert.equal(DISABLE_REASONS.length, 4, '前置断言:四档原因的注册表变了,本组用例要重看');
  for (const r of DISABLE_REASONS) {
    const want = r.key === MASKED_DISABLE_REASON ? 'mask' : 'hide';
    assert.equal(providerPlayerFacing(disabledGate(r.key)), want, `关闭原因「${r.label}」在玩家目录里应是 ${want}`);
  }
  assert.equal(providerPlayerFacing({ state: 'enabled', disabledReason: null }), 'open');
});

test('合成进单款状态行之后,五态纯函数逐档得出同样的结论(可见性 / 遮罩文案 / 可玩性)', () => {
  for (const r of DISABLE_REASONS) {
    const row = withProviderGate(OK_ROW, disabledGate(r.key));
    assert.notEqual(row, OK_ROW, `「${r.label}」应产生合成行,不是原样返回`);
    assert.equal(playableByPlayer(row), false, `「${r.label}」:关闭后一律不可玩`);
    assert.equal(gameStateOf(row).key, 'disabled', `「${r.label}」:五态应判成平台停用`);
    if (r.key === MASKED_DISABLE_REASON) {
      assert.equal(visibleToPlayer(row), true, '「上游维护」:卡片留在货架上');
      assert.equal(maskLabelOf(row), '维护中', '「上游维护」:遮罩写「维护中」');
    } else {
      assert.equal(visibleToPlayer(row), false, `「${r.label}」:整卡消失`);
      assert.equal(maskLabelOf(row), null, `「${r.label}」:消失的卡没有遮罩文案`);
    }
  }
});

test('供应商开着:原行**同一引用**返回,一个字段都不动', () => {
  const row = withProviderGate(OK_ROW, { state: 'enabled', disabledReason: null });
  assert.equal(row, OK_ROW);
});

test('未配置 / 总闸切断:整批消失;行上残留的「维护」原因不能把它救成遮罩(fail-closed)', () => {
  for (const state of ['unconfigured', 'forced-off'] as const) {
    const gate: ProviderGate = { state, disabledReason: MASKED_DISABLE_REASON };
    assert.equal(providerPlayerFacing(gate), 'hide', `${state} 不是「会回来」,不许遮罩`);
    const row = withProviderGate(OK_ROW, gate);
    assert.equal(visibleToPlayer(row), false, `${state}:合成行也必须不可见`);
    assert.equal(maskLabelOf(row), null, `${state}:合成行不许带遮罩文案`);
    assert.equal(playableByPlayer(row), false);
  }
  // 关着但原因不合法(历史行 / 直接写库)= 拿不准就当不可见。
  assert.equal(providerPlayerFacing(disabledGate(null)), 'hide');
  assert.equal(providerPlayerFacing(disabledGate('bogus')), 'hide');
  assert.equal(visibleToPlayer(withProviderGate(OK_ROW, disabledGate('bogus'))), false);
});

test('叠加(R7):更严的那条赢 —— 单款自己的停用原因保留;对方下架 + 供应商维护仍是遮罩', () => {
  // 单款「合规」停用 + 供应商「维护」:单款那条更严,玩家目录里仍是消失(不能被供应商的遮罩救回来)。
  const own = { ...OK_ROW, enabled: false, disabledReason: 'compliance' };
  const merged = withProviderGate(own, disabledGate(MASKED_DISABLE_REASON));
  assert.equal(merged, own, '单款已停用的行应原样保留自己的原因');
  assert.equal(visibleToPlayer(merged), false);
  // 单款「维护」停用 + 供应商「商务」:同样保留单款原因 —— 但这种行**玩家目录 SQL 放行了**,
  // 靠的是上层先按供应商 hide 把整批过滤掉(games.ts 那条 filter),合成本身不负责这一步。
  const ownMask = { ...OK_ROW, enabled: false, disabledReason: MASKED_DISABLE_REASON };
  assert.equal(providerPlayerFacing(disabledGate('commercial')), 'hide');
  assert.equal(withProviderGate(ownMask, disabledGate('commercial')), ownMask);
  // 对方下架(维护中)+ 供应商维护:合成后是平台停用·维护 → 仍是遮罩,不会「看得见也能开局」。
  const upstreamDown = { ...OK_ROW, upstreamEnabled: false, missingSince: new Date().toISOString() };
  const both = withProviderGate(upstreamDown, disabledGate(MASKED_DISABLE_REASON));
  assert.equal(maskLabelOf(both), '维护中');
  assert.equal(playableByPlayer(both), false);
});

// ── 接线:玩家读面必须过闸 ─────────────────────────────────────────────────

test('接线①:isGameAvailable 过供应商闸 —— 判定直接构成 if 条件、命中就 return false;select 带 provider', () => {
  const fn = regionFrom(code('src/lib/games.ts'), 'export async function isGameAvailable', '\n}\n', 'isGameAvailable 的函数体');
  assert.match(fn, /if \(pg && !\(await providerEnabled\(pg\.provider\)\)\) return false;/,
    '开局闸没了(或不再直接构成 if 条件)—— 关掉一家之后启动页 / 各家钱包的认证与下注照样放行');
  assert.match(fn, /select: \{ provider: true,/, 'select 没带 provider —— 闸拿不到供应商键');
  // 自研游戏(pg 为 null)必须原样放行,不许把「没有供应商」当成「供应商未配置」。
  assert.match(fn, /pg && !\(await providerEnabled/, '自研游戏没有出口');
});

test('接线②:玩家可见目录过供应商闸 —— 整批消失的过滤 与 「上游维护」的读侧合成,各钉一条', () => {
  const fn = regionFrom(code('src/lib/games.ts'), 'async function publishedGameMetaUncached', null, '玩家可见目录');
  assert.match(fn, /providerPlayerFacing\(gate\) !== 'hide'/, '整家关闭(非维护 / 未配置 / 总闸)的游戏没被从玩家目录过滤掉');
  assert.match(fn, /withProviderGate\(g, gate\)/, '「上游维护」没合成进单款状态行 —— 遮罩卡不会出现,玩家看到的是正常卡但点不进去');
  // 查不到闸的供应商(未登记)= fail-closed,不许默认放行。
  assert.match(fn, /\?\? \{ state: 'unconfigured', disabledReason: null \}/, '未登记的供应商默认放行了 —— 应 fail-closed');
  // 取数层把合成行喂给 maskLabelOf(遮罩文案在取数层算好传下去,组件不认识状态)。
  assert.match(code('src/lib/gameBrowse.ts'), /maskLabel: maskLabelOf\(g\)/, '取数层没算遮罩文案');
});

// 勘误(2026-09-15 战役「三方游戏修复」T03,裁决 D-255):这条原来钉的是「页面源码里出现某一句拒绝文案的字面量」。
// 那个判定是错的 —— 它钉的是实现,不是意图。T03 把启动失败的玩家文案收进了单一文案表
// (`launchFailureSpec.LAUNCH_FAILURE_PLAYER_COPY`),页面只渲染 `LaunchFailureView` 并传类别:字面量不在页面里了,
// 而「给人话、不给底层异常」这个意图一点没丢。继续钉字面量,只会逼人把文案抄回页面、绕开单一文案表。
// 意图现在由两处承担:本条(未上架分支按类别渲染 + 该类别的文案表是非空人话),
// 以及 `test/launchFailurePlayerFacing.test.ts` 的 A①(逐类渲染、原文不出现)· A④(不许读 .message)· A⑤(两个分支各渲染一次)。
test('启动页对不可用的游戏给人话文案,不是底层异常', () => {
  const page = code('src/app/games/launch/[code]/page.tsx');
  assert.match(page, /if \(!game \|\| !available\)/, '启动页不再先过 isGameAvailable');
  const unavailable = regionFrom(page, 'if (!game || !available) {', '\n  }\n', '启动页:未上架分支');
  assert.match(unavailable, /<LaunchFailureView\s+reason="unavailable"/,
    '启动页未上架分支没有按「unavailable」类别渲染失败页 —— 玩家看到的不是这一类的人话');
  const copy = LAUNCH_FAILURE_PLAYER_COPY.unavailable?.text ?? '';
  assert.ok(copy.trim().length >= 8 && !/[A-Za-z]/.test(copy),
    `文案表里「unavailable」那条不是非空人话(现为「${copy}」)—— 未上架分支会渲染出空白或内部代号`);
});

// ── 接线:后台读面不许过闸(反方向,②⁷)──────────────────────────────────────

test('反向①:租户后台游戏库(listTenantGames)与目录合成(catalogMeta)不过供应商闸 —— PRD §3.5 后台仍看得见', () => {
  const games = code('src/lib/games.ts');
  const tenant = regionFrom(games, 'export async function listTenantGames', 'async function disabledLotteryCodes', 'listTenantGames');
  assert.ok(!/providerPlayerFacing|withProviderGate|providerEnabled|providerGatesOf/.test(tenant),
    'listTenantGames 过了供应商闸 —— 关掉一家之后租户后台整家消失,运营会以为数据丢了(PRD §3.5 要的是标「供应商未启用」)');
  const cat = regionFrom(games, 'export async function catalogMeta', 'async function catalogCodes', 'catalogMeta');
  assert.ok(!/providerPlayerFacing|withProviderGate|providerEnabled|providerGatesOf/.test(cat),
    'catalogMeta 过了供应商闸 —— 平台后台的厂商 / 二级接口会跟着丢掉整家');
});

test('反向②:listProviderGames 的两条口径都不带供应商闸;includeHidden 为真时 where 是空对象', () => {
  const pg = code('src/lib/providerGames.ts');
  assert.match(pg, /where: opts\?\.includeHidden \? \{\} : \{/, 'includeHidden 为真时不再是 {} —— 后台口径被过滤了');
  assert.ok(!/providerIntegration/.test(pg),
    'providerGames.ts 引了供应商开关 —— 那条玩家口径 SQL 租户后台也在用,闸要放在 publishedGameMeta / isGameAvailable');
});

// ── 不写库 · 无第二份字面量 · 派彩路径不碰 ──────────────────────────────────

test('读侧合成,不写库:开关变化不碰 ProviderGame.enabled / upstreamEnabled / TenantGame.published', () => {
  const pi = code('src/lib/providerIntegration.ts');
  assert.ok(!/providerGame\.|tenantGame\./.test(pi), '唯一读写模块碰了游戏表 —— 开关不再是第三根独立的轴');
  const games = code('src/lib/games.ts');
  for (const fn of ['publishedGameMetaUncached', 'isGameAvailable', 'providerGatesOf']) {
    const body = regionFrom(games, `function ${fn}(`, '\n}\n', fn);
    assert.ok(!/\.(update|updateMany|upsert|create)\(/.test(body), `${fn} 在写库 —— 供应商级状态只许读侧合成`);
  }
});

test('四档原因没有第二份字面量:接入面与开局闸只引用 gameStateSpec 的常量', () => {
  for (const f of ['src/lib/providerIntegrationSpec.ts', 'src/lib/providerIntegration.ts', 'src/lib/games.ts']) {
    assert.ok(!/'(maintenance|compliance|commercial)'/.test(code(f)), `${f} 里出现了原因档的字面量 —— 该引用 DISABLE_REASONS / MASKED_DISABLE_REASON`);
  }
});

test('8 个调用点:isGameAvailable 的真实调用点数 == 注释里写的数;各家钱包不另加供应商判断(派彩路径自然不受影响)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/).filter((f) => f !== 'src/lib/games.ts');
  assert.ok(files.length >= 200, `前置断言:扫描面只有 ${files.length} 个文件,塌了`);
  const sites: string[] = [];
  for (const f of files) {
    const n = (code(f).match(/\bisGameAvailable\(/g) ?? []).length;
    for (let i = 0; i < n; i++) sites.push(f);
  }
  // 2026-09-15(T07):7 → 8。多出来的那一处是 EliteHubz 的 BetNSettle(`ehBetNSettle`)——
  // 它是**下注**入口(一次回调下注 + 派彩),按这道闸的语义必须挂;**不是派彩路径**。
  assert.equal(sites.length, 8, `isGameAvailable 现在有 ${sites.length} 个调用点,与注释 / 任务单写的 8 不符 —— 改 games.ts 里两处注释,并确认新调用点不是派彩路径:\n${sites.join('\n')}`);
  assert.match(read('src/lib/games.ts'), /这道闸的 8 个调用点/, 'games.ts 注释里的调用点数漂了');
  // 供应商闸只落在 isGameAvailable 这一处;各家钱包文件里不许再各判一遍 —— 逐处判漏一处就是
  // 「拒了派彩」或「放了下注」,而这些调用点里没有派彩路径,收在一处天然得到正确语义。
  for (const w of ['src/integrations/cryptogame/wallet.ts', 'src/integrations/elitehubz/wallet.ts']) {
    assert.ok(!/providerEnabled\(|enabledProviders\(|providerState\(/.test(code(w)), `${w} 自己判了供应商开关 —— 该收在 isGameAvailable 一处`);
  }
});
