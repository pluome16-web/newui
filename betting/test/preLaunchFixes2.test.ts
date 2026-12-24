import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync} from 'node:fs';
import { join } from 'node:path';

/**
 * 这个路径是不是被 gitignore 的构建产物。
 *
 * 用 `git check-ignore` 而不是自己解析 `.gitignore` —— 后者要重实现否定规则、目录语义、
 * 多级 ignore 文件,写错的形态是静默放过或静默误伤。
 * 非 0 退出码 = 没被忽略(这是它的正常出口,不是错误),所以吞掉异常返回 false:
 * **判不出来时倒向「按仓库路径检查」**,宁可误红也不放过真正缺失的路径。
 */
function isGitIgnored(rel: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', rel], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// 2026-08-03 第二批上线前修复的守卫。共同点是**「看起来有、实际没有」**:
// 字段写了没人读、接口有了没入口、说明写了与代码相反。这类缺陷不报错、界面正常,
// 只有真的去用的人(运营 / 玩家)会撞上,而那时已经在生产。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** 全部 .ts/.tsx 源文件的仓库相对路径。给「零调用点」这类断言用 —— 它们必须扫全仓,
 *  只扫几个猜到的文件等于没扫。 */
function listSrc(dir = 'src'): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...listSrc(rel));
    else if (/\.tsx?$/.test(e.name)) out.push(rel);
  }
  return out;
}
const SRC_TS = listSrc();

// 前置断言(T08 · S-12):`SRC_TS` 被下面 4 条「零调用点」断言共用,递归塌成 0 时它们全部恒绿。
// 两个已知实例各占 `.ts` / `.tsx` 一侧(`listSrc` 里那条后缀正则只剩一侧时,数量仍过线)。
test('前置:SRC_TS 扫描面没塌 —— 共用它的「零调用点」断言才不是空转', () => {
  assert.ok(SRC_TS.length > 300, `前置断言:扫描面为空或塌了,listSrc 只扫到 ${SRC_TS.length} 个 src 文件`);
  for (const known of ['src/lib/riskProfile.ts', 'src/app/admin/users/UsersManager.tsx']) {
    assert.ok(SRC_TS.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
});
/**
 * 去掉「勘误行」。
 *
 * **这是一条约定,不是权宜之计**:一条标了「勘误」的行,是在**引用一句已经被推翻的旧说法**
 * (「原写 X —— 实际不是」),它本身不是当下的声明。留痕对读者有价值 —— 删干净的话,
 * 下一个人只会看到新说法,不知道旧的错在哪、为什么改。
 *
 * 但对扫描声明的守卫来说,这种引用会**恒真**:
 * 今天连着栽了六次 —— 三次是我的注释、一次是配置清单的 `note`、
 * 还有勘误文案里原样抄的旧文案。形态完全一致:**扫描器分不出「主张」和「对主张的引用」**。
 *
 * 所以约定:**写勘误时必须在同一行带上「勘误」二字**,守卫据此跳过。
 * 代价说清楚:有人把一句真的错误说法混在带「勘误」的行里,守卫就抓不到 ——
 * 接受这个风险,因为它需要刻意为之,而它换来的是勘误留痕不必被删掉。
 */
const noErrata = (text: string) => text.split('\n').filter((l) => !l.includes('勘误')).join('\n');

/** 去注释 —— 注释里往往就写着被扫的那个名字,不滤会让守卫恒真(纪律 ②′)。 */
const code = (rel: string) => read(rel).split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

// ── ① KYC 已按 ADR-31 删干净 ─────────────────────────────────────────────
test('**KYC 不留残肢** —— 半删比不删更糟:字段还在、扣分还在,而没人写它', () => {
  // 原来的形态(该字段已随 KYC 一并删除):`kycStatus` 零写入路径,却有一条「未通过 −12 分」对每个玩家生效。
  // 这条守卫防的是有人日后「顺手把它加回来」——那等于恢复一个恒定噪声。
  // 「九个文件里 KYC 旧桩的四个标识符不许回来」那段循环已删除(2026-09-11 T09):
  // 退役登记表的「KYC 旧桩」条目早就登着这四个名字,且扫全部被跟踪文件,覆盖了那九个文件。
  // 下面三件登记表表达不了,留在这里:旧文件不许存在 · 风控因子清单 · ADR 改判记录。
  assert.ok(!existsSync(join(ROOT, 'src/integrations/kyc.ts')), 'integrations/kyc.ts 还在');

  // 风控评分里那条因子必须真的没了。**不能只扫 `kycUnverified`** —— 权重表里删掉名字、
  // 却把 12 直接写进 push 的话,那个名字确实不见了而扣分照旧。所以钉「因子清单」本身:
  const risk = code('src/lib/riskProfile.ts');
  const factorKeys = [...risk.matchAll(/factors\.push\(\{\s*key:\s*'([a-zA-Z]+)'/g)].map((m) => m[1]);
  // ⚠️ 勘误(2026-09-19,批 2 · T23):这条前置断言原来要求 `>= 4`,而当时确实有四项因子。
  // T23 按 PO 批准的 PRD(`2026-09-18-risk-case-model.md` §3.2 · D-343 Q2)去掉了
  // 「充值退单 / 冲正」与「充提比偏高」两项,真值变成 **2**。这里跟着降到 2 —— 改的是
  // 「扫到了没有」这个**防空转**的下限,`kyc` 那条负向断言一个字没动。
  // 因子集合本身由 `test/riskScoreByCase.test.ts` ⑤ 逐项钉死(恰为 flags + newLargeDeposit),
  // 所以这里降到 2 不会让「又冒出一项没过 PO 的因子」溜过去。
  assert.ok(factorKeys.length >= 2, `没扫到因子(实际 ${factorKeys.length} 条)—— 守卫可能在扫空字符串`);
  assert.ok(!factorKeys.includes('kyc'), `风控评分里还有 kyc 因子:${factorKeys.join(',')}`);

  // ADR 要在。**2026-09-10 起它钉的东西变了**:PO 把 KYC 从「永久不做」改判为「后期做」,
  // 所以不再要求 ADR-31 写着「永久不做」—— 那句话已经不成立,钉着它等于逼人留一句错话。
  // 现在钉「改判记录在」:没有它,下一个人读到 ADR-31 原文会以为 KYC 仍是边界。
  // 上面那几条「旧落点不许回来」不变:退役的是 8-03 删掉的旧桩。真正重做 KYC 时是新结构,
  // 开工前在这里与 retiredMechanisms 的 KYC 条目一起放开旧名。
  assert.match(read('docs/decisions.md'), /ADR-31[^\n]*KYC[^\n]*后期做/,
    'ADR-31 的标题行没写「后期做」—— 2026-09-10 的改判要跟着这条 ADR 走,否则读者会以为 KYC 仍是永久不做');
  assert.match(read('docs/decisions.md'), /2026-09-10 改判[^\n]*KYC[^\n]*后期做/,
    'ADR-31 缺 2026-09-10 改判段落 —— 只改标题不写理由,下一个人不知道原判为什么不再成立');
  // 同一条判据的第二个对象(2026-08-11)。这一个比 KYC 更需要钉:KYC 至少还留下过代码痕迹,
  // 而客服运营侧**一行代码都没写过** —— 它唯一的存在形式就是这条记录。
  assert.match(read('docs/decisions.md'), /ADR-41[^\n]*客服运营侧[^\n]*永久不做/,
    'ADR-41 没了 —— 客服运营侧从没写过代码,这条记录就是它唯一的痕迹,删了它下次盘点必然当成漏做');
});

// ── ② 提现拒绝原因:写了必须有人读 ────────────────────────────────────────
test('**拒绝原因要能被运营和玩家看见** —— 只写不读等于白写', () => {
  // 写侧:原因跟着退款分录一起进账本,玩家的余额记录才解释得了这笔钱为什么回来。
  const w = code('src/lib/withdrawals.ts');
  const reject = w.slice(w.indexOf('export async function rejectWithdrawal'));
  assert.ok(reject.length > 300, 'rejectWithdrawal 函数体没切到');
  // **必须钉进 `postJournal` 的 metadata 里,不能只扫 `rejectNote` 这个词**。
  // 证伪实测:把它从分录 metadata 里删掉后,函数开头那行 `const rejectNote = …`
  // 还在,全文匹配照样命中、守卫全绿 —— 而玩家那边已经再也看不到退回原因了
  // (纪律 ②ˣ:字符串还在,但它指的东西变了)。
  const journal = reject.slice(reject.indexOf('postJournal'), reject.indexOf('postings:'));
  assert.ok(journal.length > 40, 'postJournal 调用块没切到 —— 守卫可能在扫空字符串');
  assert.match(journal, /rejectNote/,
    '拒绝原因没有跟着这笔退款进账本 —— 玩家的余额记录里只会多一笔无法解释的入账');
  // **键名不许复用 `reason`**:那是分录的类型标识(withdrawal_rejected),
  // `ledgerKindLabel` 与玩家端的实时返水聚合都按它分支,塞自由文本进去会让两处一起错判。
  assert.match(reject, /reason: 'withdrawal_rejected'/,
    '分录的类型标识被改掉了 —— ledgerKindLabel 会认不出「提现退回」');

  // 读侧两处,少任一处这条修复就只做了一半:
  // 后台读侧 2026-08-27 搬到了 `src/lib/adminWithdrawalList.ts`(页面要服务端直出首屏 ——
  // 服务端组件不能 HTTP 调自己的接口)。**事实没变,位置变了**,守卫跟着走;
  // 路由与 lib 一起读进来,免得下次再搬又红一次。
  assert.match(
    code('src/lib/adminWithdrawalList.ts') + code('src/app/api/admin/withdrawals/route.ts'),
    /rejectReason/,
    '后台提现读侧不返回拒绝原因 —— 运营只能翻数据库');
  assert.match(code('src/app/admin/withdrawals/WithdrawalsManager.tsx'), /rejectReason/,
    '后台提现页不显示拒绝原因');
  assert.match(code('src/app/api/wallet/history/route.ts'), /rejectNote/,
    '玩家交易记录接口不返回退回原因');
  const wallet = code('src/app/(member)/wallet/WalletClient.tsx');
  assert.match(wallet, /h\.rejectNote/, '玩家端没有渲染退回原因');

  // 「有没有可展开信息」的判定**只能有一份** —— 桌面表格与移动小卡各写一遍的话,
  // 加字段时只会想起改一处,表现是「一种屏宽看得到、另一种永远看不到」(本项目栽过同型)。
  // 勘误(2026-12-24,/v2 T01):判定搬进 `lib/walletHistoryView`(与 /v2 资金明细共用),两份拼起来数,仍只许一次。
  const both = wallet + code('src/lib/walletHistoryView.ts');
  assert.match(both, /function hasDetailOf\(/, '判定没有抽成单份函数');
  const inlinePredicates = [...both.matchAll(/h\.source \|\| h\.network/g)].length;
  assert.equal(inlinePredicates, 1,
    `「有无补充信息」的表达式出现了 ${inlinePredicates} 次 —— 必须只在 hasDetailOf 里写一遍`);
});

// ── ③ 客服入口:三处引导必须指向一个真的存在的入口 ────────────────────────
//
// **2026-08-10 换了实现,这一节整段重写。** 原来钉的是「租户配一条联系方式,
// 玩家端三处共用一个组件渲染它」;现在客服入口是全局的 AI 客服悬浮球,
// 那条联系方式连同它的配置项、服务层函数、展示组件一起退役了。
//
// 保留这一节而不是删掉,是因为**它要守的那件事没变**:玩家被告知去找客服时,
// 那个客服必须真的存在。只是「存在」的判据从「配了一个字符串」变成了「客服接入配齐」。
test('**「请联系客服」必须指向一个真的存在的入口** —— 否则是把玩家指去一个不存在的地方', () => {
  // 配置入口与消费方同批交付(改动策略的硬条款:少任何一半都不许合入)。
  assert.match(code('src/app/api/admin/support/route.ts'), /applySupportConfigPatch/,
    '接口不收客服接入配置 —— 后台填了也存不进去');
  assert.match(code('src/app/admin/support/SupportClient.tsx'), /<SupportForm\s*\/>/,
    '配置卡没有被任何页面渲染 —— 文件在但没人 import 正是「能力消失」的形态');
  // 拆成独立页之后,「运营找得到」多了一层:页面存在 ≠ 菜单里有入口。
  assert.match(code('src/lib/permissions.ts'), /path: '\/admin\/support'/,
    '新页面没进左菜单 —— 只有知道地址的人点得到,等于没有');
  // 2026-08-13:图标表改成按「哪一页」做键(去掉 `/admin` `/platform` 侧前缀)——
  // 两侧同名页共用一个图标,不必登记两次,也就不会漏登记其中一侧。
  assert.match(code('src/app/admin/AdminShell.tsx'), /'\/support':/,
    '菜单项没有图标(其余项都有,少一个会很突兀)');
  // 2026-08-13 勘误:这条原来断言「`/admin/support` 在 `TENANT_ONLY_PATHS` 里」,
  // 而那张清单**零消费者** —— 断言一直是绿的,可这一页当时**一道闸都没有**
  // (没有会话检查、没有权限检查、也没有租户检查),平台超管照样打得开。
  // 「登记了没人执行也不会红」的标本。现在钉页面自己的闸。
  assert.match(code('src/app/admin/support/page.tsx'), /side:\s*'tenant'/,
    '客服接入页没有租户侧闸 —— 平台超管会进到一个属于租户的配置页');
  assert.match(code('src/lib/deploymentConfig.ts'), /key: 'supportIntegration'/,
    '配置清单里没登记它 —— 新租户开站时不会有人想起配');

  // 玩家端两处的文案必须指向在线客服,且**不许再出现任何联系方式形态**
  //(Telegram handle / 邮箱 / 外链)—— 那意味着有人又开了第二个客服入口。
  //
  // 【勘误 2026-09-05,FP-04】这两条断言原来要求文案里出现「右下角客服」——
  // **它把一个缺陷锁住了**:悬浮球在 <1024px 被 CSS 摁住(那里是底部 Tab 的「我的」),
  // 移动端右下角根本没有那个按钮。于是这道守卫在「玩家被指去一个不存在的地方」时
  // 不但不红,还要求必须这么写。判据改成:**必须说得出入口的名字,但不许指方位** ——
  // 方位在这个项目里是随屏宽变的量,而一句话只能说一个方位。
  // 判据推广(与「守卫钉的是模板里有没有这句话,不是这句话对不对」同源):
  // **把一句没验证过的指路话钉进守卫,等于给它上了锁。**
  for (const rel of ['src/components/wallet/DepositForm.tsx', 'src/components/account/ProfileForm.tsx']) {
    const src = code(rel);
    assert.match(src, /在线客服/, `${rel} 没有把玩家指向在线客服`);
    assert.doesNotMatch(noErrata(src), /右下角/, `${rel} 又开始指方位了 —— 移动端右下角是底部 Tab 的「我的」`);
    assert.doesNotMatch(src, /SupportContact/, `${rel} 还在用已退役的联系方式组件`);
  }
  // 服务端那句错误文案是第三处 —— 它不经过 React,最容易被漏掉。
  const profile = code('src/app/api/account/profile/route.ts');
  assert.match(profile, /请联系在线客服/, '生日接口的错误文案没有指向在线客服');
  assert.doesNotMatch(profile, /supportContact/, '生日接口还在拼已退役的联系方式');

  // 找回密码页是**未登录页**,靠客服系统的匿名访客能力 —— 它同样要有指路。
  // 【勘误 2026-09-05,FP-04】原断言要求出现「右下角的客服按钮」,同上 ——
  // 而这一页比另外两处更糟:它**不渲染登录弹窗**,移动端在那里连替代入口都没有,
  // 所以同批给它补了 `SupportEntry`(那条断言在 `fiatRemainder.test.ts`)。
  assert.match(code('src/app/forgot-password/ForgotClient.tsx'), /在线客服/,
    '找回密码页没有客服兜底 —— 而那一页正是玩家最需要人工的场景');
  // `noErrata`:留痕行里会原样引用被推翻的旧说法(「原文写的是『点右下角…』」),
  // 那是**对主张的引用**,不是主张本身 —— 不滤掉的话这条断言恒红(纪律 ②ʸ)。
  assert.doesNotMatch(noErrata(code('src/app/forgot-password/ForgotClient.tsx')), /右下角/,
    '找回密码页又开始指方位了');

  // 组件必须真的挂进了外壳,否则玩家端永远没有悬浮球
  //(纯函数写对、接错地方,故障形态一模一样 —— 纪律 ②⁗)。
  assert.match(code('src/app/layout.tsx'), /<SupportWidget\b/,
    'widget 没挂进 layout —— 玩家端永远不会出现客服入口');
});

// 「已退役的客服联系方式不许复活」已并进退役登记表 `src/lib/retiredMechanisms.ts`(2026-09-11 T09),
// 三个名字逐个登记;登记表连文档一起扫(原来豁免了 `docs/`),文档里的退役说明靠同一行的标记词放行。
// 原来的前置断言(T08 · S-13:下界 + 三个已知实例各占 ts / tsx / mjs 一支)移进了 `test/retiredMechanisms.test.ts`。

// ── ④ 归集清单:接口在 ≠ 运营点得到 ───────────────────────────────────────
test('归集地址清单已整体删除(2026-09-03 用户拍板)—— 不许半死不活地回来', () => {
  // 本条历史上守的是「接口在 ≠ 运营点得到」(2026-08-03 假配置面镜像)。
  // 2026-09-03 用户拍板把这块从托管归集 Tab 删除:哪些地址有钱在「资金归集」页看,
  // 签名器自己从 `/api/internal/sweep` 拉清单,从不需要这张表。
  // 删除后最怕的形态是**删一半**:组件删了接口还在(回到只能 curl 的假配置面)、
  // 或渲染删了文件还在(孤儿组件,下一个人以为是掉了渲染)。两个方向都钉死:
  const { existsSync } = require('node:fs') as typeof import('node:fs');
  assert.ok(!existsSync('src/app/admin/custody/SweepAddresses.tsx'), '组件文件回来了(孤儿或半恢复)');
  assert.ok(!existsSync('src/app/api/admin/custody/addresses'), '接口回来了 —— 没有 UI 消费方的接口就是当初那个假配置面');
  const form = code('src/app/admin/config/CustodyForm.tsx');
  assert.doesNotMatch(form, /<SweepAddresses\s*\/>/, '托管页又渲染了已删除的归集清单');
  // 要恢复这块,先回答:资金归集页的地址下钻为什么不够、两处会不会列得不一样。
});

// ── ⑤ 配置清单的 impact 不许与代码相反 ──────────────────────────────────
test('**说明写反比不写更糟** —— 运维照着配等于白配', () => {
  const dc = read('src/lib/deploymentConfig.ts');
  /** 只取这一项的 `impact:` 值。
   *
   *  **第一版取的是整行,当场被自己抓住**:同一行的 `note:` 里为了留痕**原样引用了**
   *  那句被勘误掉的旧文案,于是「旧说明又回来了」这条断言恒红。与「注释里写着被扫的
   *  那个名字」是同一个坑 —— 扫描范围必须精确到你真正想约束的那个字段。 */
  const impactOf = (key: string) => {
    const i = dc.indexOf(`key: '${key}'`);
    assert.ok(i > 0, `配置清单里找不到 ${key}`);
    const m = /impact: '((?:[^'\\]|\\.)*)'/.exec(dc.slice(i, dc.indexOf('\n', i)));
    assert.ok(m, `${key} 这一项没有 impact 说明`);
    return m![1];
  };

  // ⚠️ 这里原来有 5 条断言,钉的是「直连 PP 的两处凭据回落(模拟器地址 / mock_operator 标识 /
  // 源码里那个公开的开发密钥)不许回来」。**那家 2026-09-04 整家退役**,适配器、签名模块、
  // 模拟 RGS 路由与四条 env 登记一并删除 —— 断言的对象已经不存在,不是判据被放宽。
  // 「源码里不许有字面密钥」这条通则仍由 `test/providerSourceSwap.test.ts` 全 src/ 扫描守着。

  // PAYMENT_PROVIDER:同一缺陷类 —— 登记了一个**没有任何消费方**的配置面。
  assert.match(impactOf('PAYMENT_PROVIDER'), /没有任何代码在读它/,
    'PAYMENT_PROVIDER 的说明没说清「填了不改变任何行为」');
  // 这条反过来也承重:哪天真接了通道、`getPaymentProvider()` 开始被调用,
  // 这里会红,提示回来把上面那句「填了不改变行为」改掉 —— 否则新的说明又变成假的,
  // 只是这次错在反方向(能用却说不能用)。
  // 排除两个**说到它但不调用它**的文件:定义处,以及这份配置清单本身
  // (清单的 impact 文案里写着这个函数名 —— 「扫全仓的守卫要排除自己」,
  //  这一条今天连着踩了三次:两次是我的注释、一次是我写的 note)。
  const SELF = ['src/integrations/payments.ts', 'src/lib/deploymentConfig.ts'];
  const callers = SRC_TS.filter((rel) => !SELF.includes(rel))
    .filter((rel) => /getPaymentProvider\s*\(/.test(code(rel)));
  assert.deepEqual(callers, [],
    `getPaymentProvider() 有调用点了(${callers.join(', ')})—— 说明该改了`);
});

// ── ⑥ 里程碑打码倍数:有人读就必须有入口写 ───────────────────────────────
test('**反向假配置面** —— 代码在读、后台无入口,运营只能改数据库', () => {
  assert.match(code('src/lib/referrals.ts'), /referralMilestoneWageringMultiplier/,
    '读侧没了 —— 那这个配置项本身就该删掉,而不是留一个没人读的输入框');
  assert.match(code('src/app/api/admin/tenant/route.ts'), /referralMilestoneWagering/,
    '接口不收打码倍数');
  const form = code('src/app/admin/referrals/ReferralSettingsForm.tsx');
  assert.match(form, /referralMilestoneWagering:/, '表单没有把打码倍数提交上去');
  assert.doesNotMatch(form, /本页暂无编辑入口/, '页面还写着「本页暂无编辑入口」');
});

// ── ⑦ 文档勘误批(8–13):把「说了但不成立」的话钉住 ──────────────────────
//
// 这一组守卫的对象不是功能,是**声明**。它们防的是同一件事:
// 文档/注释描述的世界与代码的世界脱节 —— 而读者(新人、运维、下一次盘点)
// 只会读到前者,然后据此做决定。

test('**注释里提到的脚本必须真的存在** —— 指着一个不存在的文件比写「还没有」更糟', () => {
  // 通用形态,不是只钉 churn-eval 一个:
  // 2026-08-03 查出 `churnRisk.ts` 的注释写着「评估脚本(`scripts/churn-eval.ts`)」,
  // 而那个文件从来没有过。后果不是少一个脚本,是**「换模型前先跑评估」这条纪律
  // 看起来已经有载体了**,于是没人再去建它。
  // 同型教训已记在 change-discipline.md「历史 = 空」那一行:一条指着不存在文件的
  // 「已测」,比写「未测」更危险 —— 它让人不再去看这个维度。
  const missing: string[] = [];
  for (const rel of SRC_TS) {
    for (const m of noErrata(read(rel)).matchAll(/`(scripts\/[\w./-]+\.(?:ts|mjs|js))`/g)) {
      if (!existsSync(join(ROOT, m[1]))) missing.push(`${rel} → ${m[1]}`);
    }
  }
  assert.deepEqual(missing, [], `注释指向了不存在的脚本:\n  ${missing.join('\n  ')}`);
});

test('**Dockerfile 拷贝的目录必须存在** —— 否则 docker compose 必挂,而文档说它能一把拉起', () => {
  // 2026-08-03 查出:`COPY --from=builder /app/public ./public` 而仓库里没有 public/,
  // `docker compose up --build` 当天必然失败,operations.md 却写着这条命令可用。
  const df = read('Dockerfile');
  for (const m of df.matchAll(/^COPY --from=builder(?: --chown=[\w:]+)? \/app\/([\w./-]+) /gm)) {
    const src = m[1];
    // **判据是「这个路径被 gitignore 了吗」,不是一张硬编码的前缀名单**(2026-08-27 修)。
    // 被忽略 = 构建期在 builder 阶段生成的,仓库里本来就不该有,镜像里会有。
    //
    // 原来写的是 `startsWith('.next') || startsWith('node_modules')`,而 `.build-info.json`
    // **同样是构建产物**(prebuild 生成、被 gitignore —— 本文件另一条守卫正钉着这点),
    // 却不在那张名单里。于是:**本地跑过构建的机器上它存在、守卫全绿;CI 干净 checkout 上
    // 它不存在、守卫红**,而代码一个字都没错。这是「本地绿 CI 红」的标准形态 ——
    // 本地环境带着构建产物,而名单式判据每加一个产物就要有人记得回来补一行。
    if (isGitIgnored(src)) continue;
    assert.ok(existsSync(join(ROOT, src)),
      `Dockerfile 要拷 ${src},但仓库里没有这个路径 —— 镜像构建会直接失败`);
  }
});

test('**「接口已留」这类话要有代码撑着** —— 按它排期会严重低估工作量', () => {
  // 体育博彩曾在 backlog / roadmap 里标着「接口已留」,而全仓零模型零路由零赔率。
  // 这条守卫是双向的:哪天真开始做了,断言会红,提示回来把措辞改回去。
  // (backlog.md 已于 2026-08-27 并入 roadmap.md,只剩一份计划源要扫。)
  const hasSportsbook = SRC_TS.some((rel) => /sportsbook|sportsBet/i.test(code(rel)));
  const claims = [read('docs/roadmap.md')]
    .flatMap((doc) => noErrata(doc).split('\n'))
    .filter((l) => l.includes('体育博彩') && l.includes('接口已留'));
  if (hasSportsbook) {
    assert.ok(claims.length > 0, '体育博彩已经有代码了 —— 文档里的「从零开始」措辞该改回去');
  } else {
    assert.deepEqual(claims, [], '文档写着体育博彩「接口已留」,而全仓一行相关代码都没有');
  }
});

test('**同一个功能不许在唯一事实源里同时标 ❌ 和 🟢**', () => {
  // 2026-08-03 查出:「④ AI 自然语言建活动」标 ❌ 说「只差翻译层」,
  // 而紧接着下一条 🟢 说「大白话建活动已交付」—— 两条说的是同一件事。
  // 状态是唯一事实源的核心职责,自相矛盾时读者只能靠猜。
  const arch = read('docs/product-architecture.md');
  const aiLines = arch.split('\n').filter((l) => /AI 自然语言建活动|大白话建活动/.test(l));
  assert.ok(aiLines.length >= 2, `没扫到 AI 建活动的状态行(实际 ${aiLines.length} 行)—— 守卫可能在扫空字符串`);
  const marks = new Set(aiLines.flatMap((l) => [...l.matchAll(/[❌🟢🟡✅]/gu)].map((m) => m[0])));
  assert.ok(!(marks.has('❌') && marks.has('🟢')),
    `AI 建活动同时标着 ❌ 和 🟢:\n  ${aiLines.join('\n  ')}`);
});

test('**限流不许标成 ✅** —— 覆盖面是 15/133,✅ 会被读成「全站都有」', () => {
  const arch = read('docs/product-architecture.md');
  const rl = noErrata(arch).split('\n').filter((l) => l.includes('限流') && /[✅🟡]/u.test(l));
  assert.ok(rl.length > 0, '没扫到限流的状态行 —— 守卫可能在扫空字符串');
  for (const line of rl) {
    assert.ok(!line.includes('✅'), `限流被标成 ✅,而它只覆盖高危名单:\n  ${line}`);
  }
});

test('**配置清单里的每个 href 必须是真页面** —— 指向 404 的跳转就是把人送去不存在的地方', () => {
  // 2026-08-03 实机验收当场撞到:我给「客服联系方式」写的 href 是 `/admin/settings`,
  // 而 `SettingsForm` 其实由 `/admin/config` 渲染 —— 那个地址是 404。
  // **这和本批要修的缺陷完全同类**(把人指去一个不存在的地方),我自己犯了一次,
  // 而 typecheck / 单测 / E2E 全绿都看不见它:字符串合法,只是没有对应的页面。
  // 部署指南页把这些 href 渲染成可点的跳转,运营点了就是 404。
  const dc = read('src/lib/deploymentConfig.ts');
  const hrefs = [...new Set([...dc.matchAll(/href: '(\/admin\/[^']*)'/g)].map((m) => m[1]))];
  assert.ok(hrefs.length >= 10, `没扫到 href(实际 ${hrefs.length} 个)—— 守卫可能在扫空字符串`);
  const dead = hrefs.filter((h) => {
    const seg = h.slice('/admin/'.length);
    return !existsSync(join(ROOT, 'src/app/admin', seg, 'page.tsx'));
  });
  assert.deepEqual(dead, [], `这些 href 没有对应的页面(点了会 404):${dead.join(', ')}`);
});

// ── 构建产物不许进版本库(2026-08-31,一次事故换来的)───────────────────────
//
// `.gitignore` 原来是**逐个列举**构建目录的:`.next` / `.next-verify` / `.next-dev`,
// 注释还写着「别把产物提交进来」。意图是对的,机制错了 —— `NEXT_DIST_DIR` 让任何人
// 都能起一个新名字的构建目录,而名单式判据**每加一个就要有人记得回来补一行**。
//
// 兑现的形态:`.next-3007` 没进名单,**1976 个文件(解压 ~934MB)被提交进了版本库**。
// 更糟的是它属于一个还在跑的实例 —— 构建缓存每被读写一次 git 就看到一批修改,
// 于是下一个在主 checkout 里 `git add -A` 的人会再压进去一整份:**一个会反复响的棘轮**。
// 本次盘点期间我自己用的 `.next-fin-verify` 同样不在名单里,没出事只是因为
// 每次提交前都先删掉并核过 `git status` —— 换个顺序就是同一场事故。
//
// 判据用 `git check-ignore` 而不是读 `.gitignore` 的文本:它回答的是「git 此刻认不认」,
// 而文本只能证明某个字符串写过(纪律 ②ˣ)。顺带一条真实收获:**被跟踪的文件永远不会被
// 忽略**,`check-ignore` 对它们一律报「未忽略」—— 所以 `.gitignore` 改对了也救不了
// 已经进库的那些,那要 `git rm -r --cached` 单独摘。
test('构建产物目录被 git 忽略(通配,不是逐个列举)', () => {
  // 用**没被跟踪过的**名字来验通配是否生效 —— 包括一个现编的名字:
  // 逐个列举的写法过不了这一关,而通配能。
  const shouldIgnore = ['.next', '.next-verify', '.next-dev', '.next-fin-verify', '.next-9999', 'dist', 'coverage'];
  const missing = shouldIgnore.filter((d) => !isGitIgnored(d));
  assert.deepEqual(missing, [], `这些构建产物目录没被忽略,谁 \`git add -A\` 一下就会进版本库:${missing.join(', ')}`);
  // 反向:别把该跟踪的东西一起忽略掉(通配写宽了的典型形态)。
  for (const keep of ['package.json', 'src/lib/money.ts', 'next.config.mjs', 'next-env.d.ts']) {
    assert.ok(!isGitIgnored(keep) || keep === 'next-env.d.ts', `${keep} 被误伤忽略了`);
  }
});

// 上一条守的是「以后不会再进来」(`.gitignore` 通配),这一条守的是「现在没有」。
// **两条都要**:通配挡不住 `git add -f`,也挡不住有人起一个不叫 `.next` 开头的
// 产物目录(`build-tmp` / `out-verify`);而且 —— 这是本次事故最反直觉的一点 ——
// **被跟踪的文件永远不会被忽略**,`.gitignore` 改对了也救不了已经进库的。
// 所以「有没有被忽略」和「有没有被跟踪」是两个独立的事实,各钉一条。
test('版本库里没有构建产物(被跟踪 = .gitignore 救不了)', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  // 前置断言:`git ls-files` 拿不到东西时,下面逐条过滤是恒空的(纪律 ②ᶻ″)。
  assert.ok(tracked.length >= 500, `只列出 ${tracked.length} 个被跟踪文件 —— 扫描面塌了`);

  // ⚠️ `.next` 后面**必须允许后缀**(`[^/]*`)—— 写这条时第一版是 `^\.next(\/|$)`,
  // 证伪当场抓到:`.next-3007/BUILD_ID` 的下一个字符是 `-` 不是 `/`,**匹配不上**,
  // 也就是说这条守卫抓不到它本来要防的那一次事故。`NEXT_DIST_DIR` 的名字是可变的,
  // 判据也得跟着可变。其余几个保持精确匹配:`out[^/]*` 会误伤 `outbound/` 这类正当目录。
  const BUILD_DIRS = /^(\.next[^/]*|dist|build|out|coverage|node_modules)(\/|$)/;
  const bad = tracked.filter((f) => BUILD_DIRS.test(f));
  assert.deepEqual(bad.slice(0, 10), [],
    `版本库里有构建产物(共 ${bad.length} 个)。改 .gitignore 是**不够**的 —— 被跟踪的文件`
    + `不受忽略规则约束,要 \`git rm -r --cached <目录>\`(只动索引,磁盘文件不动)。`
    + `2026-08-31 的形态:1976 个文件、解压约 934MB,而那个目录属于一个还在跑的实例,`
    + `每次构建缓存被读写都会让下一个 \`git add -A\` 再压进去一整份。`);

  // 体积闸:构建产物之外,别的大文件混进来同样是事故(数据集、录屏、导出的 dump)。
  // 2MB 是经验值,守的是**机器产出的二进制块**,用体积当它的代理指标。
  //
  // ⚠️ **这个代理指标对「手写的长文本」不成立,2026-09-18 差点误伤一次**:
  // `docs/CHANGELOG.md` 是只增不减的手写历史,当天已到 2,096,385 字节、距阈值只剩 767 字节 ——
  // 也就是「下一条 CHANGELOG 必然把这条守卫踩红」,而写 CHANGELOG 是完全正当的动作
  // (「红在正确的代码上比不扫更糟,它会被人关掉」—— change-discipline 记在案)。
  // **真正的解法是切片归档**(`scripts/changelog-slice.mjs`),不是抬阈值、也不是给它开豁免:
  // 当天另一条线一度加过 `SIZE_EXEMPT` 登记表,归档落地后那条登记自己就过期了。
  // 所以这条判定能保持简单形态的前提是**归档一直在做** —— 哪天停了,它会先红在 CHANGELOG 上。
  const huge = tracked
    .map((f) => { try { return { f, size: statSync(join(ROOT, f)).size }; } catch { return { f, size: 0 }; } })
    .filter((x) => x.size > 2 * 1024 * 1024);
  assert.deepEqual(huge.map((x) => `${x.f}(${(x.size / 1048576).toFixed(1)}MB)`), [],
    '有超过 2MB 的文件被跟踪 —— 先确认它真该进版本库(git 历史删不掉,只能改写)');
});

// ── 资金托管页:Tab 条必须在卡片外面(2026-09-01 用户实拍反馈)──────────────
//
// 第一版把 `<Tabs>` 包在最外层那张 `<Card>` 里,实机上三个 Tab **看不出是 Tab** ——
// 它们贴在卡片内壁,像三个普通的文字标签。「系统配置」页的做法是
// **Tab 条直接在页头下面、每个 Tab 的内容各自一张卡片**,于是 Tab 条自然在框外。
test('资金托管:Tab 条在卡片外面,与「系统配置」页同形', () => {
  const src = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // 外层是 div 不是 Card —— Card 包着 Tabs 就是「Tab 在框里」那个形态。
  //
  // ⚠️ 锚要**带上组件那一层的缩进**(`\n  return (`,两格):文件里还有别的 `return (`
  //(`familyCard` 里那个,它返回的正是一张 Card)。第一版用 `indexOf('return (')`
  // 抓到的是那一个,于是断言恒红而布局其实是对的 —— **今天第三次栽在「锚不唯一」上**。
  assert.match(code, /\n  return \(\s*\n    <div>/,
    '最外层又变回 <Card> —— Tab 条会被包进矩形框里');
  // 每个 Tab 的内容各自一张 Card
  assert.equal((code.match(/children: \(<Card loading=\{loading\}>/g) ?? []).length, 3,
    '三个 Tab 的内容没有各自套一张 Card');
  // 就绪条必须在 Tabs **之前**:Tab 会把没打开的那块藏起来,而这一页配错会丢钱
  assert.ok(code.indexOf('未登记国库地址') < code.indexOf('<Tabs'),
    '「配置就绪」条排到 Tabs 之后了 —— 那就等于把可见性换成了整洁');
});
