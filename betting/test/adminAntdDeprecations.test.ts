import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

/**
 * 后台的 antd **弃用 prop** 登记表(2026-09-09,承接「后台水合报错」那一单)。
 *
 * ── 为什么会有这份守卫 ────────────────────────────────────────────────────
 * 上一单修掉了后台外壳的水合不匹配。关键事实是 React 18 的水合警告**一次性**
 * (同一次页面加载只报第一条),所以那条外壳级报错**把每一页上其余的 console 问题全盖住了**。
 * 它一走,后台立刻露出一层既有噪音:antd 5 的弃用告警,每页 1~2 条。
 * 而只要控制台里常年躺着"已知的老报错",「后台页改完打开浏览器看一眼、**零 console 报错**」
 * 这条验收判据就形同虚设 —— 下一个人的真报错会被它埋掉(这一单里就真的埋着一条,见 ④)。
 *
 * ── 这份表钉的是什么 ──────────────────────────────────────────────────────
 * **纯重命名的两个已经改完,不许回来**(它们与旧名逐位等价,见下);
 * **要改视觉的那个明确接受,但不许扩散** —— 登记在 `ACCEPTED` 里,新文件不许加入。
 * 登记项**会自清洁**:登记的文件里那个 prop 一旦没了,断言②会红并告诉你删掉这一条。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 只数真正写在代码里的(注释里解释「为什么改名」的那句话不算)。 */
const codeLines = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
const countIn = (src: string, needle: string) =>
  codeLines(src).reduce((n, l) => n + (l.split(needle).length - 1), 0);

/**
 * **已接受、暂不迁移**的弃用 prop。每条必须写清为什么 —— 随手可加的白名单等于没有守卫。
 */
const ACCEPTED: Record<string, { files: string[]; reason: string }> = {
  // antd 让改 `Space.Compact`。**那是视觉改动,不是重命名**:`addonAfter` 渲染的是输入框右侧
  // 一块灰底附加区,换成 Space.Compact 是「两个控件拼在一起」,宽度要逐处重调 ——
  // 而这些框配的是提现额度、风控阈值、返佣比例。整批一起动是一批视觉改造,不是顺手能做的事,
  // 需要 PO 决定要不要做、按什么样式做(`InputNumber` 的 `suffix` 是另一个候选,同样是视觉改动)。
  // 已登记进 `docs/roadmap.md` 任务池。名单里有几处挂在 `Input` 上,留在名单里是因为本守卫按文件粒度登记。
  //
  // ⚠️ **勘误(2026-09-09)**:上一段原写「**29 处**一起动」、下面 `reason` 里也写着「**29 处**」,
  // 而 `.claude/rules/admin-design.md` 与 `docs/roadmap.md` 从这里抄走了同一个数(两处已同批改掉)。
  // **那个数复现不出来** —— 按本守卫自己「只数代码行」的口径(`codeLines`)复跑,得到的数与它对不上,
  // 也没人还原得出 29 是怎么数出来的。所以**不换一个新数字**,改成指向这张表 + 一条可复跑的命令:
  //   grep -rnE 'addonAfter|addonBefore' src/app/admin src/app/platform --include='*.tsx' \
  //     | grep -vE ':[0-9]+: *(//|\*|/\*)'
  // (2026-09-09 实测过一次;文件集与下面 `files` 完全一致。)
  // 判据是 `CLAUDE.md` 那条「别在文档里手写计数 —— 手抄必漂」,而这次的漂移正是它的活例:
  // **下面这份 `files` 才是事实源,别在任何文档里再抄一份数字。**
  // **「不迁」这个结论一个字没动**(PO 2026-09-09 已拍板,理由见上),变的只有「有多少处」这个表述。
  //
  // ⚠️ **勘误(2026-09-09 T100)**:原文写的是「名单里有几处挂在 `Input` 上 —— 那些没有被弃用
  // (只有 `InputNumber` 的被弃用)」。
  // 那句话是**假的**:`Input` 上的这两个 prop **同样被弃用**,同样指向 `Space.Compact`。
  // 取证(antd 5.29.3,两处各自独立):
  //   `node_modules/antd/lib/input/Input.js:71-75`         → [['addonAfter','Space.Compact'],['addonBefore','Space.Compact']]
  //   `node_modules/antd/lib/input-number/index.js:37-38`  → 同一张表
  // 唯一不报的是 antd **自己内部**的 `Input.Search`(它给底层 Input 传 `_skipAddonWarning: true`),
  // 与我们写不写 `Input` 无关。实测 `/admin/reconciliation` 打出的原文就是
  // `[antd: Input] addonBefore is deprecated`,来源是本名单里的
  // `ReconciliationClient.tsx:356/:357` 两行 `<Input addonBefore=…>`。
  // ⚠️ 它**只在开发构建下打印**(那两处 `deprecated(...)` 都锁在 `process.env.NODE_ENV !== 'production'` 里)——
  // 所以「在生产实例上扫控制台没看到」不能拿来证明这句旧说法,那正是它当初能站住的原因。
  //
  // **结论没变:仍然不迁**(PO 已拍板,理由见上一段 —— 是视觉改造不是重命名)。
  // 变的只是**为什么它们留在名单里**:不是「`Input` 那几处根本不用管」,
  // 而是「`Input` 与 `InputNumber` 的都被弃用了,一起等 PO 那批视觉改造」。
  // 这个差别是有后果的:按旧说法,有人会以为可以放心地在 `Input` 上新写 `addonBefore` —— 那会多一条常驻告警。
  'addonAfter|addonBefore': {
    reason: '改成 Space.Compact 是视觉改造(落点以本条 files 为准 · 表单配的是额度与风控阈值),要 PO 拍板,已进 roadmap 任务池',
    files: [
      'src/app/admin/config/CustodyForm.tsx',
      'src/app/admin/config/LoginAlertForm.tsx',
      'src/app/admin/notifications/AdminNotificationsClient.tsx',
      'src/app/admin/rebate-rules/RebateRulesClient.tsx',
      'src/app/admin/referrals/ReferralSettingsForm.tsx',
      'src/app/admin/risk/RiskRulesForm.tsx',
      'src/app/admin/venues/VenuesClient.tsx',
      'src/app/admin/vip/VipForm.tsx',
      'src/app/admin/withdrawals/WithdrawalRulesForm.tsx',
    ],
  },
  // ⚠️ **勘误(2026-09-09,T101 续)**:这里原来还登记着一条 `onDropdownVisibleChange`
  // (返水规则页 / 打码贡献页两处)。**登记的理由从来不是代码,是并行会话**:那两个文件
  // 当时在别的会话手里未提交,按「主树里别人的在途文件一个都不许动」不能碰。
  // T101 改的正是这两页,两页于是落到同一双手里 —— PO 拍板一起迁,**本条登记已删除**。
  // 迁法是**纯重命名**(antd 内部 `onOpenChange || onDropdownVisibleChange`,逐位等价)。
  // 它不再由登记表看着,改由下面断言①的**零残留**那一段 + 断言③的逐文件落点数钉住:
  // 旧名一处都不许再出现,而新名必须在**那两页各有一处** —— 光删掉 prop 也能让告警消失,
  // 而那是行为改动(下拉打开时不再去取整份游戏目录 → 选项永远空着,运营只会以为「怎么找不到那款」)。
};

const files = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);

test('① 已弃用的 prop 只许出现在登记表里的文件中', () => {
  assert.ok(files.length >= 100, `扫描面塌了(只拿到 ${files.length} 个后台 tsx)—— 断言会空转`);
  // 已经迁完的那些:一处都不许剩(都是纯重命名,antd 内部把新旧名合并成同一个值)。
  // ⚠️ **迁完之后必须补一条这样的零残留断言** —— 迁完就把登记从 ACCEPTED 里删掉,
  // 而删掉之后下面那个循环再也不会扫这个名字,旧名可以大摇大摆地回来(2026-09-09 T101 续:
  // `onDropdownVisibleChange` 删登记时差点漏了这一步)。
  for (const f of files) {
    assert.equal(countIn(read(f), 'destroyOnClose'), 0,
      `${f} 又用上了 destroyOnClose —— 它在 antd 5.29 已弃用,请写 destroyOnHidden(逐位等价)`);
    assert.equal(countIn(read(f), 'onDropdownVisibleChange'), 0,
      `${f} 又用上了 onDropdownVisibleChange —— 它在 antd 5.29 已弃用,请写 onOpenChange(逐位等价)`);
  }
  for (const [prop, { files: allowed }] of Object.entries(ACCEPTED)) {
    const re = new RegExp(prop);
    for (const f of files) {
      if (allowed.includes(f)) continue;
      assert.ok(!codeLines(read(f)).some((l) => re.test(l)),
        `${f} 新用了已弃用的 ${prop} —— 它会在这一页常驻一条 console 报错,把别人的真报错埋掉;要么改掉,要么进 ACCEPTED 并写明理由`);
    }
  }
});

test('② 登记项会自清洁:登记的文件里那个 prop 已经没了,就该把这条登记删掉', () => {
  for (const [prop, { files: allowed }] of Object.entries(ACCEPTED)) {
    const re = new RegExp(prop);
    for (const f of allowed) {
      assert.ok(codeLines(read(f)).some((l) => re.test(l)),
        `ACCEPTED['${prop}'] 里的 ${f} 已经不含它了 —— 这条登记陈旧了,把它从名单里删掉即可(陈旧的豁免会静默扩大成「这个文件随便用」)`);
    }
  }
});

test('③ 迁走的是**改名**不是删掉 —— 每个落点逐个钉,少一处会红', () => {
  // ⚠️ 把 `destroyOnClose` 直接删掉也能让告警消失,而那是**行为改动**:
  // 弹窗/抽屉关闭后内容不再销毁,下次打开会带着上次的输入值(改余额、拒绝提现这种弹窗尤其危险)。
  // 所以这里按文件钉住替换后的落点数,**不合并成一条「全站至少有 N 处」**(合并的话删掉某一处照样绿)。
  const expected: Record<string, number> = {
    'src/app/platform/tenants/TenantManager.tsx': 1,
    'src/app/platform/provider-settlement/PendingRoundsPanel.tsx': 1,
    'src/app/admin/operators/OperatorsClient.tsx': 4,
    'src/app/admin/banners/BannersClient.tsx': 1,
    'src/app/admin/deposits/ManualCreditModal.tsx': 1,
    'src/app/admin/venues/VenuesClient.tsx': 1,
    'src/app/admin/users/UsersManager.tsx': 3,
    // 4 而不是 5:那句解释改名的注释里也出现了这个词,而计数只数代码行。
    'src/app/admin/users/Profile360Drawer.tsx': 4,
    'src/app/admin/withdrawals/WithdrawalsManager.tsx': 3,
    'src/app/admin/rounds/RoundsTable.tsx': 1,
    // 2026-09-11:AI 对话面板随积木台退役,落点换成积木台自己的三个弹窗
    'src/app/admin/promo-rules/PromoBuilder.tsx': 2,
    'src/app/admin/promo-rules/BlockEditor.tsx': 1,
    'src/app/admin/promo-rules/PromoRulesClient.tsx': 1,
    'src/app/admin/promo-rules/RuleStatsDrawer.tsx': 1,
    'src/app/admin/risk/RiskClient.tsx': 2,
    // 本期赔率弹窗随「期次管理」拆出去了(PO 2026-09-11 拆页,D-164),落点跟着搬。
    'src/app/admin/lottery-draws/LotteryDrawsClient.tsx': 1,
  };
  for (const [f, n] of Object.entries(expected)) {
    assert.ok(countIn(read(f), 'destroyOnHidden') >= n,
      `${f} 的 destroyOnHidden 少于 ${n} 处 —— 是不是把 prop 删掉了?那会让弹窗关闭后不再销毁内容(下次打开带着上次的输入)`);
  }

  // `onDropdownVisibleChange` → `onOpenChange`(2026-09-09 T101 续)。同样**逐页各钉一条**:
  // 合并成「全站至少有 2 处」的话,删掉其中一页照样绿(纪律 ②⁷)。
  // 删掉 prop 也能消掉告警,而那一页的排除名单下拉从此**永远不去取游戏目录** ——
  // 选项恒空、零报错,运营只会以为「怎么一款也搜不到」。
  for (const f of [
    'src/app/admin/rebate-rules/RebateRulesClient.tsx',
    'src/app/admin/wager-rules/WagerRulesClient.tsx',
  ]) {
    assert.equal(countIn(read(f), 'onOpenChange'), 1,
      `${f} 的 onOpenChange 不是 1 处 —— 是不是把 prop 删掉了?那样排除名单的下拉不再懒加载游戏目录,选项恒空且零报错`);
  }
});
