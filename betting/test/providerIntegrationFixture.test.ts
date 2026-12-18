import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// 供应商接入行(`ProviderIntegration`)夹具的**结构守卫**(2026-09-06,战役 task-18)。
//
// ── 它要解决的是什么 ────────────────────────────────────────────────────────
// 这张表的主键是 `provider`,**全库一行、没有 `tenantId`** —— 于是项目里那条
// 「整个租户自建、跑完删掉」的夹具纪律(`scripts/e2eFixture.ts` 的 `fixtureTenant`)
// 在它上面**结构性地不成立**:自建租户躲不开一张没有租户维度的表。
//
// 2026-09-05 实撞(战役教训 L-17):T02 把 EliteHubz 那一行指向自己的 mock 服务器,
// T03 同时段在验「启动成功才发埋点」—— 本机根本没有对方凭据,而那款游戏**真的启动成功了**,
// 它顺着 T02 的 mock 走通。T03 差一点把这次成功当成自己的正向用例。**假绿只差一步。**
// 两张单**都没做错任何事**,这正说明靠纪律挡不住,得有个机器判据。
//
// 所以:凡是要动这一行的 E2E,都必须经 `scripts/providerIntegrationFixture.ts`——
// 它在拍快照前先取一把占用,拿不到就直接失败(不排队、不静默继续)。
// 绕过夹具直接 `prisma.providerIntegration.update(...)` 的脚本**不会取占用**,
// 于是它既踩别人、也不会被别人的占用挡住,而两边跑起来都是绿的。

const ROOT = join(__dirname, '..');
const FIXTURE = 'scripts/providerIntegrationFixture.ts';
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/** 去掉注释再匹配:注释里写出 `prisma.providerIntegration.create` 的形状不算命中(纪律 ②′)。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 写这张表的方法。读方法(findUnique/findMany/count)不算 —— 读不会踩别人。 */
const WRITE_CALL = /\b(?:prisma|tx|db|client)\.providerIntegration\.(update|updateMany|upsert|create|createMany|delete|deleteMany)\b/;

function e2eScripts(): string[] {
  return repoFiles(/^scripts\/e2e-[A-Za-z0-9-]+\.ts$/);
}

// ── 夹具不许给加密密钥兜底(2026-09-13,战役「聚合器加密密钥透传」T01 · 台账 D-214)──────────
// 这里原有一行 `process.env.CUSTODY_ENC_KEY ??= '<E2E 专用值>'`,理由写的是「import prisma 时会整份装进 .env,
// 所以正常情况下兜底不生效」—— 那个前提不成立。shell 没 export 钥匙的机器上它**恒生效**:脚本用专用钥匙、
// 测试实例(`next start` 读 .env)用真钥匙,两边各一把。现在钥匙只从聚合器补缺 / shell / CI 来,
// 单独跑且没钥匙时红在「CUSTODY_ENC_KEY 未配置」—— 诚实的红。
test('夹具**不许**给 CUSTODY_ENC_KEY 兜底(`??=` / `=` / `||`)—— 兜底会让脚本与测试实例各用一把钥匙', () => {
  const src = read(FIXTURE);
  // 按锚点切「模块顶层初始化」那一段(原 `??=` 就在这里);锚点丢了 regionFrom 直接炸,不会切出空串恒真(纪律 ②ᵃ)
  const head = stripComments(regionFrom(src, 'assertTestDb();', 'const CLAIM_PREFIX',
    '夹具加密钥兜底守卫 · 模块顶层初始化段'));
  assert.doesNotMatch(head, /CUSTODY_ENC_KEY/,
    `${FIXTURE} 的模块顶层又碰了 CUSTODY_ENC_KEY —— 夹具不许给加密密钥兜底:\n`
    + 'shell 没 export 钥匙时它恒生效,脚本写进去的密文测试实例解不开。钥匙只许来自聚合器补缺 / shell / CI。');
  // 整个文件(去注释)也不许出现给它赋值的写法 —— 挪到函数里同样是兜底
  assert.doesNotMatch(stripComments(src), /process\.env\.CUSTODY_ENC_KEY\s*(\?\?=|\|\|=|=(?!=))|process\.env\.CUSTODY_ENC_KEY\s*\|\|/,
    `${FIXTURE} 里出现了给 CUSTODY_ENC_KEY 赋值 / 兜底的写法 —— 见上`);
  // 那段错误注释的勘误要在(纪律 ②ʸ:勘误留痕,别让下一个人把「Prisma 会顺手装 .env」当事实再写回去)
  assert.ok(src.split('\n').some((l) => l.includes('勘误') && l.includes('整份装进')),
    `${FIXTURE} 里「Prisma 会整份装进 .env」那句的勘误不见了`);
});

test('**扫描面前置断言** —— 塌了的话下面几条会空转而全绿(纪律 ②ᶻ″)', () => {
  const scripts = e2eScripts();
  assert.ok(scripts.length >= 5, `只扫到 ${scripts.length} 个 e2e 脚本,扫描面可能塌了`);
  // 只断言数量会被存量文件掩盖 —— 再钉两个**本机制的代表性使用方**必须在集合里。
  for (const f of ['scripts/e2e-elitehubz.ts', 'scripts/e2e-provider-config.ts']) {
    assert.ok(scripts.includes(f), `代表性使用方 ${f} 不在扫描面里 —— 扫描面取法有问题,不是它不存在`);
  }
});

test('**动供应商接入行的 E2E 必须经夹具** —— 绕过去的脚本不取占用,会静默踩别人', () => {
  const offenders = e2eScripts().filter((f) => {
    const src = read(f);
    if (!WRITE_CALL.test(stripComments(src))) return false;
    return !src.includes('providerIntegrationFixture');
  });
  assert.deepEqual(offenders, [],
    `这些 E2E 直接写 ProviderIntegration 那一行,却没经 ${FIXTURE}:\n  ${offenders.join('\n  ')}\n`
    + '那一行是全库唯一一行(主键 provider,没有租户维度),绕过夹具 = 不取占用 = 与别的脚本互相踩,\n'
    + '而两边跑起来都是绿的(2026-09-05 T02/T03 实撞)。改成经夹具的 snapshot/restore/configure。');
});

test('**拍快照必须先取占用** —— 顺序反过来,快照拍到的可能已经是别人的中间态', () => {
  const body = regionFrom(read(FIXTURE), 'export async function snapshotIntegrationRow',
    '\nexport async function restoreIntegrationRow', '占用标记守卫 · snapshotIntegrationRow');
  const acquireAt = body.indexOf('acquireClaim(');
  const readAt = body.indexOf('providerIntegration.findUnique');
  assert.ok(acquireAt >= 0, 'snapshotIntegrationRow 里没有取占用 —— 那把锁没人在拿');
  assert.ok(readAt >= 0, 'snapshotIntegrationRow 里找不到读那一行的语句 —— 守卫失去目标');
  assert.ok(acquireAt < readAt, '取占用必须在读之前:反过来的话快照拍到的可能是别人改了一半的值');
});

test('**释放挂在「跑完」上,不是「跑绿」上** —— 挂在绿上时一次失败就把锁永久留下', () => {
  const body = regionFrom(read(FIXTURE), 'export async function restoreIntegrationRow',
    '\nasync function doRestore', '占用标记守卫 · restoreIntegrationRow');
  // 钉的是结构而不是「文件里出现过 releaseClaim」:出现过但写在 try 里面,
  // 一次失败照样把锁留下,而下一轮的红出现在别人身上。
  assert.match(body, /finally\s*\{[^}]*releaseClaim\(provider\)/,
    'restoreIntegrationRow 必须在 finally 里释放占用 —— 放回那一步自己抛的话,锁会永久留在库里');
});

test('**冲突就失败,不许排队等** —— 等待会掩盖「两个会话在抢」这件事本身', () => {
  const src = read(FIXTURE);
  const body = regionFrom(src, 'async function acquireClaim',
    '\n/**\n * 释放。', '占用标记守卫 · acquireClaim');
  assert.match(body, /throw new Error\(/, 'acquireClaim 拿不到占用时必须抛');
  // 负向断言:片段取不到会被 fnBody 直接炸掉(纪律 ②ᵃ),不会切出空串恒真。
  assert.doesNotMatch(body, /while\s*\(|setTimeout|setInterval|sleep\(/,
    'acquireClaim 里出现了等待/轮询 —— 本机制刻意不排队:排队会让回归莫名其妙地慢,并掩盖抢占本身');
  assert.match(body, /STALE_CLAIM_MS/, '必须有过期接管:死进程留下的锁不该要人来清');
});

test('**占用标记的行为有一条真跑的 E2E** —— 结构守卫看不出「它此刻还灵不灵」(纪律 ②ˣ)', () => {
  const probe = 'scripts/e2e-provider-fixture-claim.ts';
  assert.ok(e2eScripts().includes(probe), `${probe} 不在了 —— 占用标记的四条行为(冲突/释放/异常出口/接管)就没人跑了`);
  const agg = read('scripts/test-rewards.mjs');
  assert.ok(agg.includes(probe), `${probe} 没接进回归聚合器,写了不跑等于没写`);
});

// ── 「用到闸」的一侧:不写这一行,但**依赖它开着** ────────────────────────────
//
// 上面几条守的是「谁写这一行」。2026-09-10 实撞的是**另一半**:脚本自己不写这一行,
// 却调用了要过供应商开局闸的入口 —— 闸是 fail-closed 的(接入行不存在且 env 也没有 =
// 未配置 = 拒),于是:
//   · 开发机 `.env` 里有 `CRYPTOGAME_*` → 接入面首次读会自愈导入一行 → 闸开着 → **绿**;
//   · CI 没有 .env、workflow 也不传这几个变量 → 未配置 → `cgBet` 抛 `game_not_shelved` → **红**。
// 同一份代码两个环境结论相反,而两边单看都对。当天的代价:发布流水线的测试闸红在这里,
// `db` 与 `deploy` 因 `needs` 全被挡住,生产停在九天前的提交上。
//
// 判据不手抄入口清单 —— **从代码里算**哪些钱包入口过这道闸(见 `gatedWalletEntries`),
// 新增入口自动进扫描面。手抄的清单会在下一个入口加进来时静默失效。
const GAMES_GATE = 'isGameAvailable';

/** 钱包文件里,函数体真的调了开局闸的那些导出入口。派彩/冲正类不在其中(它们刻意不看闸)。 */
function gatedWalletEntries(): { file: string; fn: string }[] {
  const out: { file: string; fn: string }[] = [];
  for (const f of repoFiles(/^src\/integrations\/[a-z0-9]+\/wallet\.ts$/)) {
    const src = stripComments(read(f));
    const marks = [...src.matchAll(/export\s+async\s+function\s+(\w+)\s*\(/g)]
      .map((m) => ({ fn: m[1], at: m.index ?? 0 }));
    marks.forEach((m, i) => {
      const body = src.slice(m.at, i + 1 < marks.length ? marks[i + 1].at : src.length);
      if (new RegExp(`\\b${GAMES_GATE}\\s*\\(`).test(body)) out.push({ file: f, fn: m.fn });
    });
  }
  return out;
}

test('**前置断言** —— 算不出「过闸的入口」的话,下面那条会空转而全绿', () => {
  const gated = gatedWalletEntries();
  assert.ok(gated.length >= 2,
    `只算出 ${gated.length} 个过开局闸的钱包入口(期望 ≥2)—— 取法失效了,不是它们不存在:\n`
    + `  钱包文件:${repoFiles(/^src\/integrations\/[a-z0-9]+\/wallet\.ts$/).join(', ') || '(一个都没扫到)'}`);
  // 钉一个代表:cgBet 是 2026-09-10 那次实撞的落点,它掉出集合 = 取法坏了。
  assert.ok(gated.some((g) => g.fn === 'cgBet'),
    `cgBet 不在「过闸入口」集合里 —— 要么闸被挪走了,要么本守卫的切函数体方式失效了。实际算出:${gated.map((g) => g.fn).join(', ')}`);
});

test('**依赖开局闸的 E2E 必须自己把接入行配好** —— 靠本机 .env 恰好有,等于只在 CI 上红', () => {
  const gated = gatedWalletEntries().map((g) => g.fn);
  const offenders = e2eScripts().filter((f) => {
    const code = stripComments(read(f));
    // ⚠️ 放行的判据必须落在**去注释后的真 import 上**,不是「文件里出现过这个名字」——
    // 第一版写的是 `src.includes('providerIntegrationFixture')`,而这些脚本的注释里
    // 普遍写着「见 providerIntegrationFixture.ts」,于是**断言恒真**:把 import 整行删掉
    // 守卫照样绿(2026-09-10 写这条时当场证伪撞到,纪律 ②ʸ)。
    if (/from\s+'\.\/providerIntegrationFixture'/.test(code)) return false; // 自己配了,放行
    const usesWallet = gated.some((fn) => new RegExp(`\\b${fn}\\s*\\(`).test(code));
    // 直接调闸本身的也算:它读到的是同一个 fail-closed 结论(2026-09-10 第二个落点
    // `e2e-category-override` 就是这么红的 —— 三方游戏整批消失,前置断言拦下)。
    const usesGate = new RegExp(`\\b${GAMES_GATE}\\s*\\(`).test(code);
    return usesWallet || usesGate;
  });
  assert.deepEqual(offenders, [],
    `这些 E2E 依赖「供应商开着」这个前提,却没有自己把接入行配上:\n  ${offenders.join('\n  ')}\n`
    + '那道闸 fail-closed:没有接入行、环境变量也没有 = 未配置 = 拒。开发机的 .env 里恰好有,\n'
    + 'CI 没有 —— 于是本地全绿、CI 全红,而两边代码一模一样。\n'
    + `改法:进门 snapshotIntegrationRow → configureIntegration(…, { enabled: true }) → finally restoreIntegrationRow(见 ${FIXTURE})。`);
});
