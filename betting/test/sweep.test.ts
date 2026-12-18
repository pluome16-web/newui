import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 归集(2026-09-01 资金板块盘点 F6)的守卫。
//
// 改之前:归集只有一张**只读的地址清单**,做没做、归了多少**库里一个字都不存** ——
// 运营答得出「还有多少散在充值地址里」(F4 的副产品),答不出「已经归了多少」。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const API = strip(readFileSync('src/app/api/internal/sweep/route.ts', 'utf8'));
const SIGNER = strip(readFileSync('scripts/sweep-signer.mjs', 'utf8'));

test('归集接口与出款签名器同一套认证 —— 平台不碰私钥', () => {
  assert.match(API, /tenantPayoutSecret\(tenant\)/, '没有用租户的 signer 密钥认证');
  assert.match(API, /crypto\.timingSafeEqual/, '密钥比较不是恒定时间的');
  assert.match(API, /ipRateLimit\(req, `sweep:/, '没接限流 —— signer 密钥可被在线爆破');
  // 反向:平台侧**绝不能**出现任何私钥/助记词
  for (const forbidden of ['PRIVATE_KEY', 'MNEMONIC', 'XPRV', 'signTransaction']) {
    assert.ok(!API.includes(forbidden), `平台侧出现了 ${forbidden} —— 平台永远不该碰私钥`);
  }
});

test('只列真入过账的地址 —— 与偿付能力共用同一个取数函数,不是各写一遍', () => {
  // 2026-09-02 盘点 #6:此前「真收到过钱的地址」这个谓词在归集清单与偿付能力
  // **各写了一份**,连 distinct 少一维的缺陷(#1)都各带一份。守卫原来只 grep
  // 'CREDITED' 出现过 —— 证明不了同源(纪律 ②ˣ)。现在钉三件事:
  // ① 谓词只住在共用件里,判据(CREDITED · distinct 两维)钉在那一处;
  const LIB = strip(readFileSync('src/lib/fundedAddresses.ts', 'utf8'));
  assert.match(LIB, /status: 'CREDITED'/, '共用件筛的不是已入账的订单');
  assert.match(LIB, /distinct: \['address', 'network'\]/,
    'distinct 少了 network 一维 —— 同一个 EVM 地址服务该族所有链,地址在两条链都收过钱时另一条链会被折掉(盘点 #1)');
  // ② 两个消费方都真的接了线(纪律 ②⁗:函数写对、接错地方,故障形态一模一样);
  assert.match(API, /fundedDepositTargets/, '归集清单没走共用件');
  const SOLV = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  assert.match(SOLV, /fundedDepositTargets/, '偿付能力没走共用件');
  // ③ 各自不许再长回一份自己的查询。
  assert.ok(!API.includes('depositOrder.findMany'), '归集清单又自己查了一遍 depositOrder —— 谓词回到各写一遍');
  assert.ok(!SOLV.includes('depositOrder.findMany'), '偿付能力又自己查了一遍 depositOrder —— 谓词回到各写一遍');
  assert.match(API, /derivationIndex/, '没带派生序号 —— 签名器算不出私钥');
});

test('关链不弃管存量:清单只标注不过滤,偿付把曾收过钱的链并进扫描面', () => {
  // 2026-09-02 用户翻案拍板:关链是「暂停收钱」不是「弃管存量」——
  // 原来两边都按 liveNetworks 过滤,租户关掉一条链,该链上已收的钱就从
  // 归集清单与偿付能力同时消失(钱还在链上,监控面上蒸发,零信号)。
  assert.match(API, /networkDisabled: !live\.has\(f\.network\)/, '清单没给已停用链打标');
  assert.ok(!/live\.has\(f\.network\)\)\s*continue/.test(API), '清单又按 live 过滤掉已停用链的存量了');
  const SOLV = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  assert.match(SOLV, /\.\.\.liveNetworks\(tenant\),\s*\.\.\.fundedRows\.map\(\(r\) => r\.network\)/,
    '偿付能力的扫描面没把曾收过钱的链并进去 —— 关链后该链资产从监控面蒸发');
});

test('待归集超阈值提醒:入口与读侧同批(配置面不许只有一半)', () => {
  // 2026-09-02 盘点 #9。「运营能改它的地方」与「真的去读它的代码」缺任何一半
  // 都是假配置面(CLAUDE.md 铁律)。三处各钉一条,不合并(纪律 ②⁷)。
  const SOLV = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  assert.match(SOLV, /sweep-backlog:/, '偿付核对没接待归集阈值判定 —— 阈值成了没人读的假配置面');
  assert.match(SOLV, /sweepAlertUsd\(t\)/, '阈值没从租户配置读 —— 后台改了不生效');
  const ROUTE = strip(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'));
  assert.match(ROUTE, /setSweepAlert/, '后台接口没有改阈值的动作 —— 反向假配置面(代码读了、没地方改)');
  const FORM = strip(readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8'));
  assert.match(FORM, /setSweepAlert/, '托管页没有阈值入口 —— 运营点不到');
});

test('回报是幂等的:同一笔广播报两次只留一行', () => {
  const post = regionFrom(API, 'export async function POST', '\n}\n', '回报接口');
  assert.match(post, /createMany/, '不是用 createMany + skipDuplicates 做幂等');
  assert.match(post, /skipDuplicates: true/, '没有 skipDuplicates');
  // 事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1),所以全仓口径都不用 create + catch。
  assert.doesNotMatch(post, /catch[\s\S]{0,80}P2002/, '用了 create + 捕获唯一冲突,与全仓口径不一致');
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  const model = schema.slice(schema.indexOf('model SweepRecord'), schema.indexOf('model ChainScanStatus'));
  // 锚含 tokenContract(PRD 2026-09-02 R1):一笔 tx 批量归两个币是两件事实,键少一维
  // 会把第二个币静默丢弃(新类 K)。
  assert.match(model, /@@unique\(\[tenantId, network, txHash, tokenContract\]\)/, '幂等锚没了或少了 token 维');
  // **tokenContract 必须 NOT NULL** —— nullable 进唯一锚 = PG 视 NULL 互不相等 = 锚整个失效(C-27)。
  // 守卫钉「非空」本身,不只钉锚(R1)。
  const tokenLine = model.split('\n').find((l) => /^\s*tokenContract\s/.test(l));
  assert.ok(tokenLine, '前置断言:SweepRecord 里没找到 tokenContract 列');
  assert.ok(!tokenLine!.includes('String?'), 'tokenContract 变成 nullable 了 —— 进了唯一锚的 NULL 互不相等,幂等锚整个失效(C-27)');
});

test('回报归属校验:to 必须是国库、from 必须是真收到过钱的充值地址(R5/R6)', () => {
  const post = regionFrom(API, 'export async function POST', '\n}\n', '回报接口');
  assert.match(post, /sweepReportViolation\(/, 'POST 没做归属校验 —— 持密钥者可向监控面灌任意数字');
  const VERIFY = strip(readFileSync('src/lib/sweepVerify.ts', 'utf8'));
  // 大小写口径(R5):EVM 用 insensitive(库里是 checksum 格式,第三方签名器报小写不许误拒)。
  assert.match(VERIFY, /mode: 'insensitive'/, 'from 校验不是大小写不敏感 —— 小写地址的合法回报会被误拒');
  // 规模口径(R6):单条 exists 查询,不许拉全量再 includes(会把 #7 刚收窄的又放大)。
  assert.match(VERIFY, /depositOrder\.findFirst/, 'from 校验不是单条 exists 查询');
  // 锚归一化(R5):大小写变体不许绕锚开两行。
  // ⚠️ **勘误(2026-09-04 本地 Nile 实撞)**:这条原来写的是
  // 「必须出现 `body.tokenContract.toLowerCase()`」——**它把一个缺陷钉住了**。
  // 转小写对 EVM 无损,但 **Tron 的 base58 地址大小写敏感**,小写之后解不回地址,
  // 那条链上每一笔归集的验真都必然失败(交易真实存在、金额也对得上,监控面却红着)。
  // 归一化的目的是「同一个币的任何写法落到同一个值」,不是「变成小写」——
  // 现在钉的是**调了按链族的归一化函数**,行为断言在 `test/sweepTokenAnchor.test.ts`。
  assert.match(post, /tokenContract: anchorTokenContract\(/, 'tokenContract 没走归一化 —— 大小写变体绕锚');
  assert.doesNotMatch(post, /tokenContract: body\.tokenContract\.toLowerCase\(\)/,
    '又把上报的合约直接转小写了 —— Tron 的地址会再次被写坏');
});

test('验真与补录挂在每日核对轮上,且绝不进账本', () => {
  const SOLV = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  // 接线断言(纪律 ②⁗):函数写对、没人调,故障形态一模一样。
  assert.match(SOLV, /verifyPendingSweeps\(t,/, '验真没挂上每日轮 —— PENDING 永远不转正');
  assert.match(SOLV, /backfillSweeps\(t,/, '补录没挂上每日轮 —— 丢失的回报永远缺行');
  assert.match(SOLV, /sweep-verify:/, '验真失败没接告警 —— MISMATCH 无人知晓');
  const VERIFY = strip(readFileSync('src/lib/sweepVerify.ts', 'utf8'));
  assert.ok(!VERIFY.includes('postJournal'), '验真/补录碰了账本 —— ADR-20 红线');
  assert.ok(!VERIFY.includes('getOrCreateAccount'), '验真/补录碰了账户 —— ADR-20 红线');
});

test('累计已归集排除验真失败的行(R7,2026-09-02 起锚在资金归集页接口)', () => {
  const route = readFileSync('src/app/api/admin/sweep/overview/route.ts', 'utf8');
  // 验过是假的还计入 = 灌进来的假数字继续抬累计直到有人处置。
  assert.match(route, /sweepRecord\.aggregate\(\{ where: \{ \.\.\.tenantFilter, status: \{ not: 'MISMATCH' \} \}/,
    '累计已归集没排除 MISMATCH —— 假数字照抬累计');
  // 待验真与验真失败分开数(R2):两者处置相反,不许折成一个数。
  assert.match(route, /status: 'PENDING' \} \}\)/, '没单独数待验真');
});

test('每日核对轮顺带写按链快照;失败链保留旧数只翻标记(没查到 ≠ 0)', () => {
  const SOLV = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  // 接线断言(纪律 ②⁗):快照函数写对、没人调,新页永远空态。
  assert.match(SOLV, /writeDailyChainSnapshot\(t\.id, r\.sweepScan/, '核对轮没写按链快照 —— 新页与对账页总数没数据源');
  assert.match(SOLV, /failed: true, failReason:/, '失败链没进快照的失败分支 —— 会被当成 0');
  // 纯层那半(failed 构建直接抛)由 test/sweepByChain.test.ts 的行为断言钉住。
});

test('归集不进账本 —— 同一个主体在自己两个地址之间挪钱', () => {
  // 记成分录会凭空多出一进一出,把 GGR 与资金毛利桥的口径带歪。
  assert.ok(!API.includes('postJournal'), '归集写进了账本 —— 会把 GGR 口径带歪');
  assert.ok(!API.includes('getOrCreateAccount'), '归集碰了账户');
});

test('签名器必须回头核对派生出来的地址', () => {
  // 派生路径差一位就会签到一个不存在的地址上,而那笔 gas 是真花出去的。
  assert.match(SIGNER, /wallet\.address\.toLowerCase\(\) !== t\.address\.toLowerCase\(\)/,
    '没有核对派生地址与平台给的是否一致');
  assert.match(SIGNER, /throw new Error\(`派生对不上/, '对不上时没有停手');
});

test('签名器默认只看不动', () => {
  // 它动的是真钱,默认写入的工具一旦被误跑没有回头路(与 secrets:reencrypt 同一条口径)。
  assert.match(SIGNER, /const APPLY = process\.argv\.includes\('--apply'\)/, '没有显式的写入开关');
  assert.match(SIGNER, /if \(!APPLY\) return \{ wouldSweep/, '只看模式仍然会广播');
});

test('Tron 归集已实现(2026-09-03):派生核对 + 垫 TRX + 签名广播,三样缺一不可', () => {
  // 此前这条钉的是「未实现要显式打出来」;实现后反转 —— 现在最怕的形态是
  // 「三步少一步」:少核对 = 手续费花在不相干地址;少垫资 = 主力链(波场 USDT)
  // 归集全数失败;少接线 = 回到静默跳过。
  assert.ok(!SIGNER.includes('尚未实现'), '签名器还留着「尚未实现」的旧话 —— 文案与实现相反');
  assert.match(SIGNER, /async function sweepTron/, 'Tron 归集函数没了');
  const tron = regionFrom(SIGNER, 'async function sweepTron', '\n}\n', 'Tron 归集');
  assert.match(tron, /addr !== t\.address/, 'Tron 没做派生回头核对 —— 手续费会花在不相干的地址上');
  assert.match(tron, /SWEEP_GAS_PK_TRON/, 'Tron 没有垫 TRX 的分支 —— 充值地址付不起手续费,归集全数失败');
  assert.match(tron, /tronSignAndBroadcast/, 'Tron 没签名广播');
  // 接线(纪律 ②⁗):函数写对、主循环没调,故障形态就是当初的静默跳过。
  assert.match(SIGNER, /t\.family === 'TRON' \? await sweepTron\(t\) : await sweepEvm\(t\)/, 'Tron 分支没接进主循环');
});

test('「已归集」与「待归集」在资金归集页同屏;资金安全页留总数与入口(拆页决定 5)', () => {
  // 2026-09-02 sweep-ops-page:归集读数整块搬去 /admin/sweep,对账页只留资产口径那一半。
  // 2026-09-29 T28:资产口径那一半随偿付块从旧「对账管理」页搬到「资金安全」页,断言跟着搬。
  // **strip 注释再断言**(纪律 ②′ 第三坑):注释里也写着这些词,不滤的话
  // UI 被删掉而注释还在,守卫恒真 —— 装这条守卫时证伪当场撞到(改了注释没改 UI 还绿)。
  const ui = strip(readFileSync('src/app/admin/sweep/SweepClient.tsx', 'utf8'));
  assert.match(ui, /累计已归集/, '资金归集页没显示已归集');
  assert.match(ui, /按链待归集/, '资金归集页没显示待归集 —— 两个数各答一半,少一个就答不全');
  const recon = strip(readFileSync('src/app/admin/reconciliation/safety/SafetyClient.tsx', 'utf8'));
  assert.match(recon, /待归集/, '资金安全页把待归集总数也拆没了 —— 可用资产旁边不再说明还散在充值地址上的那部分');
  assert.match(recon, /\/admin\/sweep/, '资金安全页没有指向资金归集页的入口');
});

test('待归集展示单源:全部读 sweep-bychain 快照,不再读 solvency 里那份(S1)', () => {
  // 重查只刷快照 —— 谁还在读 solvency 的 unswept,谁就会在重查后显示旧数(两处列得不一样)。
  // 2026-09-29 T28:租户侧的待归集随偿付块搬到资金安全页(取数 `reconSafetyPage.ts`,映射 `reconSafetyViewSpec.ts`)。
  const funds = strip(readFileSync('src/lib/reconSafetyPage.ts', 'utf8'));
  assert.match(funds, /readChainSnapshot\(tenantId\)/, '资金安全页的待归集没读快照');
  const view = strip(readFileSync('src/lib/reconSafetyViewSpec.ts', 'utf8'));
  assert.doesNotMatch(view, /s\.unsweptCents/, '资金安全页还在读 solvency 里的 unswept —— 重查后两处各说各的');
  const platform = strip(readFileSync('src/app/api/platform/solvency/route.ts', 'utf8'));
  assert.match(platform, /parseChainSnapshot/, '平台偿付列的待归集没读快照');
  assert.ok(!platform.includes('usd(s.unsweptCents)'), '平台偿付列还在读 solvency 里的 unswept');
});

test('「验真」三态在页面上有说明,且三处落点共用一份文案(2026-09-03 用户提出)', () => {
  // 运营看到「待验真 / 已验真 / 验真失败」不知道什么意思 —— 说明必须长在页面上。
  // 三处逐处各钉(纪律 ②⁷):批次表表头、明细弹窗表头、记录卡图例;删掉任一处不许绿。
  const ui = strip(readFileSync('src/app/admin/sweep/SweepClient.tsx', 'utf8'));
  const help = regionFrom(ui, 'const SWEEP_VERIFY_HELP', 'function VerifyHeader', '验真说明·文案单源');
  for (const st of ['PENDING', 'VERIFIED', 'MISMATCH']) assert.match(help, new RegExp(`status: '${st}'`), `说明表缺 ${st} 这一档`);
  // 数的是值(`action: '…'`),不是类型标注里的 `action: string` —— 装守卫时证伪撞到:按 /action:/ 数会多算一条。
  assert.equal((help.match(/action: '/g) ?? []).length, 3, '三档里有一档只讲了"是什么"、没讲"该做什么"(每档各一条 action)');
  // 落点 1/2:两张表的「验真」表头都换成带说明的组件(各一处,用 key 区分)
  assert.match(ui, /title: <VerifyHeader \/>, key: 'verify'/, '批次表「验真」表头没挂说明');
  assert.match(ui, /title: <VerifyHeader \/>, dataIndex: 'status', key: 'status'/, '明细弹窗「验真」表头没挂说明');
  // 落点 3:记录卡图例
  assert.match(ui, /message="「验真」是什么"/, '历次归集记录卡没有验真图例');
  // 单源:图例与表头都从 SWEEP_VERIFY_HELP 渲染,不许各写一份
  assert.equal((ui.match(/SWEEP_VERIFY_HELP\.map/g) ?? []).length, 2, '说明文案没有从单源渲染(应恰好两处 map:表头 + 图例)');
});

test('验真失败的处置全站只有资金归集页一处(拆页决定 5)', () => {
  const sweepUi = readFileSync('src/app/admin/sweep/SweepClient.tsx', 'utf8');
  assert.match(sweepUi, /sweep-ack/, '资金归集页没有处置调用 —— 处置能力消失');
  const recon = readFileSync('src/app/admin/reconciliation/ReconciliationClient.tsx', 'utf8');
  assert.ok(!recon.includes('sweep-ack'), '对账页还留着处置调用 —— 同一动作两处落点');
});

/**
 * **归集签名器上报的字段,必须覆盖平台校验要求的每一个**(2026-09-01 批 D 实撞)。
 *
 * 多代币改造给回报加了必填的 `tokenContract`(平台按它取小数位,不按链取),
 * 而参考签名器的 `report({...})` 没跟着加。后果不是「归集没跑」——
 * **链上转账已经广播出去了**,钱进了国库,回报被平台以参数错误打回,
 * `SweepRecord` 一行没有,对账页会一直认为那笔还没归集。
 * 排查时链上和账上对不上,而两边各自看都「正常」。
 *
 * 这条钉的是**契约**不是字段名单:路由 schema 里加任何必填项,这里立刻红。
 * `tenant` 由 `report()` 自己拼进去,不在调用方的 body 里,所以豁免。
 */
test('签名器回报带齐平台要求的全部必填字段(tenant 由 report() 自拼)', () => {
  const route = readFileSync('src/app/api/internal/sweep/route.ts', 'utf8');
  const signer = readFileSync('scripts/sweep-signer.mjs', 'utf8');

  const schema = route.split('const ReportSchema = z.object({')[1]?.split('});')[0];
  assert.ok(schema, '前置断言:没找到 ReportSchema —— 守卫在空转');
  const required = [...schema.matchAll(/^\s*(\w+): z\.(?!.*\.optional\(\))/gm)].map((m) => m[1]);
  assert.ok(required.length >= 5, `前置断言:只解析出 ${required.length} 个必填项,正则失配了`);

  const call = signer.split('await report({')[1]?.split('});')[0];
  assert.ok(call, '前置断言:没找到 report({...}) 调用');

  const missing = required.filter((k) => k !== 'tenant' && !new RegExp(`(^|[\\s,{])${k}:`).test(call));
  assert.deepEqual(missing, [],
    `签名器回报缺这些字段,平台会打回,而链上的转账已经发出去了:${missing.join('、')}`);

  // `tenant` 确实是 report() 自己拼的,不是漏了 —— 否则上面的豁免就成了掩盖。
  assert.match(signer, /JSON\.stringify\(\{ tenant: TENANT, \.\.\.body \}\)/,
    'tenant 不再由 report() 自拼,上面的豁免变成了掩盖');
});

test('单族没登记国库时,被跳过的目标要计数带出去并在签名器打出来(2026-09-03 Nile 实撞)', () => {
  // 只要另一个族配了国库,「没登记国库」的大警告就不触发,这个族的目标无声消失 ——
  // 用户对着「跳过 5 个」完全看不出还有 Nile 的钱没进清单。两侧各钉一条(纪律 ②⁷)。
  assert.match(API, /skippedNoTreasury\[family\] = \(skippedNoTreasury\[family\] \?\? 0\) \+ 1/, '接口没数被跳过的目标');
  assert.match(API, /targets, skippedNoTreasury/, '计数没进响应体 —— 声明了没下发等于没数');
  assert.match(SIGNER, /skippedNoTreasury/, '签名器没把「该族没国库」说出来');
});

test('批次号:签名器每趟一个并随回报上传;接口收(2026-09-03 批次视图)', () => {
  // runId 在 zod 里是 optional(第三方签名器不带也能报),所以上面按 required 扫的
  // 契约守卫罩不住它 —— 单独钉:签名器丢了它的话,批次视图会把每趟都归进「未分批次」,
  // 而页面看起来完全正常(汇总还在,只是永远只有一组)。
  assert.match(SIGNER, /const RUN_ID = `run_/, '签名器没生成批次号');
  assert.match(SIGNER, /runId: RUN_ID/, '签名器回报没带批次号 —— 批次视图退化成一个大杂烩组');
  assert.match(API, /runId: z\.string\(\)\.max\(64\)\.optional\(\)/, '回报接口没收批次号(必须是 optional —— 第三方签名器兼容)');
  assert.match(API, /runId: body\.runId \?\? null/, '批次号没落库');
});
