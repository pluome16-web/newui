import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { playerUiV2Enabled, isPlayerUiV2Path } from '../src/lib/playerUiV2Config';
import { regionFrom } from './sliceAt';

// 新版玩家前端 /v2 的租户开关与路径判据(PRD `docs/prd/2026-12-19-new-ui-v2-integration.md` §3.4 · §11 E)。
// 行为断言两个方向都断:该开的开、该关的关;边界值(字符串 "true"、`/v2x` 前缀撞名)单独成条,
// 失败信息点名是哪一个输入。路由布局「关着 → 404」的行为在 `scripts/e2e-v2-switch.ts`(起站走 HTTP)。

function read(p: string): string {
  return readFileSync(p, 'utf8');
}
/** 去注释(块注释先剥,同 minigames.test.ts)。 */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');
}

// ── 读取函数:未配 = 关,只认 === true ──────────────────────────────────────

test('开关:playerUiV2 === true 才算开', () => {
  assert.equal(playerUiV2Enabled({ playerUiV2: true }), true, '{ playerUiV2: true } 应为开');
  assert.equal(playerUiV2Enabled({ playerUiV2: true, brandName: '甲站', minigames: { luckywheel: true } }), true,
    '与别的配置键并存时也应为开');
});

test('开关:字符串 "true" 不算开(只认布尔,防 Boolean() / 真值判断)', () => {
  assert.equal(playerUiV2Enabled({ playerUiV2: 'true' }), false, '字符串 "true" 被当成了开');
  assert.equal(playerUiV2Enabled({ playerUiV2: 'false' }), false, '字符串 "false" 被当成了开');
});

test('开关:其它真值也不算开(1 / 对象 / 数组)', () => {
  for (const v of [1, 'yes', {}, [], [true], { on: true }]) {
    assert.equal(playerUiV2Enabled({ playerUiV2: v }), false, `${JSON.stringify(v)} 被当成了开`);
  }
});

test('开关:缺键 / false / null / undefined = 关', () => {
  assert.equal(playerUiV2Enabled({}), false, '缺键应为关(存量租户默认关)');
  assert.equal(playerUiV2Enabled({ brandName: '甲站' }), false, '有别的键、缺本键应为关');
  assert.equal(playerUiV2Enabled({ playerUiV2: false }), false, 'false 应为关');
  assert.equal(playerUiV2Enabled({ playerUiV2: null }), false, '键值 null 应为关');
  assert.equal(playerUiV2Enabled({ playerUiV2: undefined }), false, '键值 undefined 应为关');
});

test('开关:config 本身不是对象 = 关,且不抛', () => {
  for (const c of [null, undefined, true, 'playerUiV2', 0, 42, [], [{ playerUiV2: true }]]) {
    assert.doesNotThrow(() => playerUiV2Enabled(c), `${JSON.stringify(c)} 让读取函数抛了`);
    assert.equal(playerUiV2Enabled(c), false, `config = ${JSON.stringify(c)} 应为关`);
  }
});

// ── 路径判据:等于 /v2 或以 /v2/ 开头 ──────────────────────────────────────

test('路径:/v2 与 /v2/ 下的子路径属于新版前端', () => {
  for (const p of ['/v2', '/v2/', '/v2/login', '/v2/games/slots', '/v2/me']) {
    assert.equal(isPlayerUiV2Path(p), true, `${p} 应属于 /v2`);
  }
});

test('路径:/v2x 这类前缀撞名不属于新版前端(防 startsWith("/v2"))', () => {
  for (const p of ['/v2x', '/v2025', '/v2-promo', '/v20/login']) {
    assert.equal(isPlayerUiV2Path(p), false, `${p} 被误判成 /v2(前缀撞名)`);
  }
});

test('路径:旧站地址不属于新版前端', () => {
  for (const p of ['/', '', '/promotions', '/login', '/games/v2', '/account/v2', '/V2']) {
    assert.equal(isPlayerUiV2Path(p), false, `${JSON.stringify(p)} 被误判成 /v2`);
  }
});

// ── 接线(纯函数守卫不覆盖调用点,见 change-discipline ②⁗)────────────────────

test('接线:根布局的 isBare 用的是 isPlayerUiV2Path,旧两项判据原样保留', () => {
  // 不过 code():根布局注释里有「`/play/*`」这类字面,块注释剥除会从那里一路吃到下一个 `*/`,把判据行一起剥掉。
  // 这里断言的是一整行可执行代码(行首缩进 + const),注释里不会长出这一行。
  const src = read('src/app/layout.tsx');
  assert.match(src, /^ {2}const isBare = isAdminSurface\(pathname\) \|\| pathname\.startsWith\('\/play'\) \|\| isPlayerUiV2Path\(pathname\);$/m,
    '根布局 isBare 判据被改了:要么丢了 /v2,要么旧的后台 / play 判据变了');
  assert.doesNotMatch(src, /^(?!\s*\/\/).*startsWith\('\/v2'\)/m, '根布局代码里出现了 startsWith(\'/v2\') —— 会误伤 /v2x');
});

test('接线:/v2 开关闸读开关,关着 notFound(),读取异常写服务端日志', () => {
  const src = code(read('src/app/v2/gate.ts'));
  const body = regionFrom(src, 'export async function requirePlayerUiV2', null, '/v2 开关闸');
  assert.match(body, /resolveTenant\(\)/, '/v2 开关闸没按 Host 取租户');
  assert.match(body, /playerUiV2Enabled\(tenant\?\.config\)/, '/v2 开关闸没调读取函数');
  assert.match(body, /catch \(e\) \{\s*console\.error\(/, '/v2 开关闸读取异常没有写服务端日志(PRD §3.4 不静默)');
  assert.match(body, /\}\s*if \(!enabled\) notFound\(\);\s*\}\s*$/, '/v2 开关闸关着时没有 notFound(),或 notFound() 被包进了 try(会被 catch 吞掉)');
});

/** `src/app/v2/` 下全部 layout.tsx / page.tsx(相对仓库根)。 */
function v2RouteFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(full);
      else if (e.name === 'layout.tsx' || e.name === 'page.tsx') out.push(full);
    }
  };
  walk('src/app/v2');
  return out.sort();
}

test('接线:/v2 下每个 layout.tsx 与 page.tsx 都先过开关闸(布局与页面并行渲染,只挡布局挡不住页面)', () => {
  const files = v2RouteFiles();
  assert.ok(files.includes('src/app/v2/layout.tsx') && files.includes('src/app/v2/page.tsx'),
    `只扫到 ${JSON.stringify(files)} —— 扫描面塌了,下面逐个文件的断言会空转`);
  for (const f of files) {
    const body = regionFrom(code(read(f)), 'export default async function', null, `${f} 的默认导出`);
    assert.match(body, /^[\s\S]*?\)\s*\{\s*await requirePlayerUiV2\(\);/,
      `${f}:默认导出的第一句不是 await requirePlayerUiV2() —— 开关关着时这一段照样会执行(甚至把输出写进 404 响应)`);
  }
});

test('接线:租户设置保存路径声明了 playerUiV2,并真的写进 config', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.match(route, /^ {2}playerUiV2: z\.boolean\(\)\.optional\(\),$/m, 'zod 没声明 playerUiV2 —— 会被静默剥掉');
  assert.match(route, /if \(d\.playerUiV2 !== undefined\) cfg\.playerUiV2 = d\.playerUiV2;/, 'zod 收了但没写进 config —— 假配置面的另一半');
});

test('接线:后台站点基础页的开关提交 playerUiV2,并按服务端回读', () => {
  const src = code(read('src/app/admin/settings/SettingsForm.tsx'));
  assert.match(src, /body: JSON\.stringify\(\{ playerUiV2: on \}\)/, '后台开关没提交 playerUiV2');
  assert.match(src, /playerUiV2\?: boolean;/, '本地手抄的 TenantConfig 没同步 playerUiV2');
  assert.match(src, /setV2On\(playerUiV2Enabled\(t\.config\)\)/, '后台开关的回显没用 playerUiV2Enabled —— 与 /v2 守卫各算一份口径');
  assert.match(src, /label="启用新版玩家前端\(\/v2\)"/, '开关标题不是 PRD 定的那句');
  assert.match(src, /关闭时 \/v2 不可访问/, '说明文案没写明「关闭时 /v2 不可访问」(PRD §3.4)');
});
