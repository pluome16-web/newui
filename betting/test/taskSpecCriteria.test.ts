import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// ── 派单必填项守卫:量测类任务的「完成判据」必须先证明测量工具是对的 ──────────────
//
// 2026-09-09,战役「按形态扫全仓」教训 L-38:「拿别人的输出当事实」这一族一个战役里出现 7 次
// (`ps` 截断当成「环境变量不存在」· 「不是 git 仓库」的红当成真红 · 中文路径让扫描面塌成 0 而测试全绿 ·
// 宽松 grep 数出 90 实为 45 · zsh `PIPESTATUS` 空值当 EXIT=0 · 指挥官把执行会话的转述当事实)。
// 七次里有五次是派单里手写的两条判据当场抓到的(「两个方向都要断」「先解释数字差」)——
// 它有效,但靠指挥官每张单手写一遍,漏写就没有。协议 §6 第三档:同一形态第二次出现必须升级成机器判据。
// 所以拆两半:能扫的这一半装在这里(派单骨架是必填项,可以扫);只能写字的那一半(L-44 守卫红了怎么办)
// 在 change-discipline.md,明写「无机器判据,靠 review 兜」。
//
// ── 2026-09-10 加两条同形检查(战役「注单编号与状态」教训 L-76,PO 同日同意)────────────────
// 派单漏了「必然连带」的那一层,第三次:L-70 漏了钉形状的守卫 · L-72 漏了文档回写层 · L-76 漏了实机证据条款。
// 三次的共同点:派单的要求由指挥官凭记忆列,漏掉的永远是「改了 X 必然连带 Y」的那个 Y。
// 能从派单**自身**推出来的连带有两条,装在这里:
//   (a) 触碰面有页面 / 组件 → 完成判据必须要实机证据 —— 后台页实测列宽 / 横滚 / 行高,玩家页 375px 与桌面各一份。
//       这就是协议 §8.3 第 7 条要执行会话交的东西;派单不写,执行会话就不会交(T10 那次正是这样)。
//   (b) 触碰面有 `src/` → 第 2 或第 3 节必须有一张「文档回写」表,对照 CLAUDE.md 的 Doc Maintenance 表逐行勾过。
// 「触碰面」只认第 5 节(标题含「文件触碰面」),且**先切掉「不碰 / 不许碰 / 不动」之后的内容** ——
// 活战役里好几张单在触碰面里写「**不碰** `src/app/admin/`」「不碰 `src/` `test/`」,不切的话会红在正确的单上。
// 「只读」标注的路径同样不算(T12,见 `stripNonTouch`)。
//
// 扫描面:`docs/campaigns/*/task-*.md`,**只扫活战役**(plan.md 里没有「战役到此为止」的**宣告句**,判定见 `isClosedPlan`)——
// 收口的目录是历史留存,派单早于规矩;规矩不回溯,但**新派的单一张都不放过**。
// 2026-09-10 改(裁决 D-125):原判据是 plan 全文**包含**那几个字,于是「## 6. 收尾判据(战役到此为止时逐条核)」
// 这种条件句把一个活战役判成了收口、它的派单一张都没扫。现在只认宣告,不认条件与引用。
// 扫描面走 `repoFiles`(`-z`,中文路径不转义)—— 装这条守卫时第一遍用裸 `git ls-files` 数出 0 张单而一声不响,
// 正是 L-38 那一族(T10 的形状),自己先撞了一次。
//
// ── 2026-09-11 加第四条(同一战役教训 L-81 / 裁决 D-140,PO 同日定)──────────────────────────
// 同一形态第四次(L-70 / L-72 / L-76 / L-81):T03 新建注单号登记表,派单没列 `src/lib/reporting.ts` ——
// `test/capture.test.ts` 要求 schema 里每个 model 都在上报中心的上报清单或排除清单里登记归属,新建一张表不登记,
// 全量测试当场红;执行会话撞红后停下来问、PO 同意出界才补上。
//   (c) 触碰面有 `prisma/schema.prisma` → 同时列 `src/lib/reporting.ts`,或第 2 / 3 节表态「不新增模型」
//       (只给已有表加列时,已有的 model 早就登记过,不必动登记册)。判定见 `captureRegistryVerdict`。

const ROOT = join(__dirname, '..');

/** 「量测类任务」的判据:任务要报数字或装守卫。凭这几个形状认,写在这里让人能改、能证伪。 */
const MEASURING = [
  /守卫/,                    // 装守卫 / 改守卫 / 守卫两个方向
  /test\/[\w-]+\.test\.ts/,  // 交付物里点名了测试文件
  /扫描面/,                  // 扫全仓类
  /计数|数出|报数|统计/,      // 要报一个数
  /\d+\s*处/,                // 「N 处」这种声称
];

/**
 * 「先证明测量工具是对的」这一类判据的形状。任一命中即算有。
 * 关键词由本守卫定(任务单 T13 授权),要加新形状改这里并补一条构造 fixture。
 */
const TOOL_CRITERION = [
  /两个方向/,                      // 装守卫的:拿掉已知实例必红 · 构造反例必红
  /数字差|对不上.{0,8}(先|要)解释/, // 报数的:先解释这个数与上游/已有数字的差
  /测量工具/,                      // 直说
  /先证明/,                        // 「先证明 X 是对的」
  /扫描面.{0,12}(塌|为 ?0|下限|前置断言)/, // 扫描面的前置断言
];

/**
 * 后台页 / 玩家页的落点。`src/components/admin` 是后台组件,归后台那一档。
 * 玩家页 = `src/app/` 下除 `admin` / `platform` / `api` 以外的全部 + `src/components/` 非 admin(裁决 D-126)。
 * 原来只认 `src/app/(member)`,散在 `src/app` 下的钱包页、六合彩投注页等不查。`api` 是接口不是页面。
 */
const ADMIN_UI = /src\/app\/(?:admin|platform)\b|src\/components\/admin\b/;
const PLAYER_UI = /src\/app\/(?!(?:admin|platform|api)\b)|src\/components\/(?!admin\b)/;
const SRC = /(?:^|[^\w/.-])src\//m;

/** 实机证据条款的形状(协议 §8.3 第 7 条)。每一维单独判,缺哪一维报哪一维。 */
const ADMIN_EVIDENCE: Array<[string, RegExp]> = [
  ['列宽', /列宽|各列.{0,6}宽度/],
  ['横滚(scroll.x)', /横滚|横向滚动|scroll\.?x/i],
  ['行高', /行高/],
];
const PLAYER_EVIDENCE: Array<[string, RegExp]> = [
  ['375px', /375/],
  ['桌面', /桌面/],
];

/** 触碰面里「不碰什么」的写法;从它开始到行尾都不算触碰面。 */
const NEGATION = /\*{0,2}(?:不碰|不许碰|不要碰|不动|绝不)/;

/**
 * 触碰面里「只读」一类标注(T12)。它后面的路径只是取证 / 参照,不是写入面。
 *
 * 原来的判定错在哪:只认否定词,没认「只读」。于是
 * 「**只读**:`docs/inventory/` · … · `src/`(只 grep 取证)」被当成碰了 `src/`,
 * 一张写得完全正确、不写 `src/` 的单被要求补「文档回写」表(核销与台账 task-01,2026-09-10 实撞)。
 *
 * **为什么不像否定词那样切到行尾**:否定词后面跟的是「不做的事」,切到行尾不会漏掉写入;
 * 「只读」后面常常紧跟写入(「只读 `docs/x.md`,改 `src/lib/y.ts`」)。切到行尾会把写入一起丢掉 ——
 * 那是**静默**方向(该要文档回写表的单一声不响地过了),与收口判定 D-125 同一类代价。
 * 所以只读段只管到最早出现的这三样之一为止:分句标点 · 写入动词 · 否定词(否定词接手,照旧切到行尾)。
 * 认不出边界时宁可早停:早停只会让后面的只读路径被当成触碰,守卫多红一次,看得见。
 *
 * 前面紧挨着「改 / 成 / 为」的不算标注:「`GamesClient.tsx`(改只读)」是把某样东西**改成**只读,是写入
 * (系数按场馆定价 task-03 第 5 节原文)。
 * 「只 grep」「参照」与「只读」同义,task-01 那一行里「(只 grep 取证)」就是这种说明。
 * 只认**前缀**:标注之前的路径照旧算 —— 「`src/lib/venueGroupSpec.ts` ← 只读复用,尽量别改」这种后缀写法
 * 没法可靠地判它管到哪个路径,按触碰算(响的那一边)。
 */
const READ_ONLY = /(?<![改成为])只读|只\s*grep|参照/;
const READ_ONLY_END = /[,，;；。]|改|写|新增|新建|删|加|建|挪|搬|替换/;

/** 一行触碰面去掉「不算触碰」的部分:否定词之后到行尾 · 只读标注之后到它的边界。 */
export function stripNonTouch(line: string): string {
  let kept = '';
  let rest = line;
  for (;;) {
    const neg = rest.search(NEGATION);
    const ro = READ_ONLY.exec(rest);
    if (neg >= 0 && (!ro || neg <= ro.index)) return kept + rest.slice(0, neg);
    if (!ro) return kept + rest;
    kept += rest.slice(0, ro.index);
    const after = rest.slice(ro.index + ro[0].length);
    const ends = [after.search(READ_ONLY_END), after.search(NEGATION)].filter((i) => i >= 0);
    if (ends.length === 0) return kept;
    rest = after.slice(Math.min(...ends));
  }
}

const CLOSED_MARK = '战役到此为止';

/**
 * 那句话后面紧跟什么,才算「宣告」:跳过 `**` / `_` 强调符与空白之后,是句末标点、左括号(收口日期注)或行尾。
 *
 * 为什么用「正面列出宣告的收尾」而不是「排除条件句的『时』」:两个方向的代价不对称。
 * 把收口战役误判成活的 → 它的旧派单被扫、守卫红 —— 吵,但看得见;
 * 把活战役误判成收口 → 它的派单一张都不扫、全绿 —— **静默**,D-125 撞的正是这一边。
 * 所以判据要偏向「认不出就当活的」:只认明确的宣告收尾,「……时」「……之前」「若……,则」这类条件写法
 * 一律落到「不是宣告」,不必逐个枚举。
 *
 * **不按「是不是标题」判**:已收口的「增长与忠诚修复」「返水按场馆定价」正是把这句写成标题
 * (`# 🏁 …(…收口)`),而条件句那个反例也是标题 —— 标题不是区分二者的维度,句子怎么收尾才是。
 */
const DECLARATION_TAIL = /^[*_\s]*(?:[。.!！(（]|$)/;

/**
 * 引用不是宣告:行内代码、围栏代码块、「」『』“” 引号里的那句话,是在**提到**它(裁决里转述旧判据、
 * 协议里写「明写『战役到此为止』」),不是在**说**它。先抹掉再判。
 * 实例:本战役 plan 的 D-125 那一行同时有「战役到此为止」(引号)与 `# 🏁 战役到此为止(…收口)`(行内代码)——
 * 后者的收尾恰好是左括号,不抹掉就会把活战役判成收口。
 */
function stripMentions(text: string): string {
  let fence: string | null = null; // 围栏代码块(含引用块里的)整块抹掉;没闭合就抹到文末 —— 那是「认不出 → 当活的」那一边
  return text
    .split('\n')
    .map((line) => {
      const m = /^[\s>]*(`{3,}|~{3,})/.exec(line);
      if (fence !== null) {
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
        return '';
      }
      if (m) { fence = m[1]; return ''; }
      return line.replace(/`[^`]*`/g, '').replace(/「[^」]*」|『[^』]*』|“[^”]*”/g, '');
    })
    .join('\n');
}

/** 一份 plan 收口了没有:任一行里有「战役到此为止」的宣告句即算收口(判定口径见 `DECLARATION_TAIL` 与 `stripMentions`)。 */
export function isClosedPlan(text: string): boolean {
  for (const line of stripMentions(text).split('\n')) {
    for (let i = line.indexOf(CLOSED_MARK); i >= 0; i = line.indexOf(CLOSED_MARK, i + 1)) {
      if (DECLARATION_TAIL.test(line.slice(i + CLOSED_MARK.length))) return true;
    }
  }
  return false;
}

type Rule = 'measuring' | 'liveEvidence' | 'docWriteback' | 'captureRegistry';

/**
 * 登记式豁免:规矩之前派出的单,按「哪一条规矩」分别登记。
 * **自清洁**:文件没了、或那一条已经补上了都红,提示删这一行。
 * 已收口战役的豁免留着无害、不必删;要清理随时可清,不强制 —— 强制会让收口的指挥官改不了的文件变红(D-127)。
 */
const GRANDFATHERED: Array<{ file: string; rule: Rule; why: string }> = [
  // ── measuring(2026-09-09 起)──
  // 12 张 = 装守卫当天用守卫自己的口径跑出来的 offenders(不是手数的)。
  // 2026-09-02-对账优化 · 2026-09-02-法币充值支付:plan 里没有收口标记(早于「收口必写那句」的规矩),
  // 但 retiredMechanisms 那边按已收口处理 —— 两个判据不一致,已在 T13 回报里交底,这里按文件登记。
  // 2026-09-10:「按形态扫全仓」收口,它名下 task-09 / task-11 两条随 T11 第一轮删了,剩 10 张。不加回来,也不必再删别的:
  // 收口战役的单不再被扫,豁免留着不豁免任何东西(D-127 撤掉了当时逼人删的那条断言)。
  { file: 'docs/campaigns/2026-09-02-对账优化/task-01-审查与设计.md', rule: 'measuring', why: '派单早于规矩;战役实际已停' },
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-03-服务端接入与配置面.md', rule: 'measuring', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-04-玩家端支付流.md', rule: 'measuring', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-01-纯层取数改当前配置.md', rule: 'measuring', why: '派单早于规矩(同日上午)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-02-四个调用点接线与删冗余.md', rule: 'measuring', why: '派单早于规矩(同日上午)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-04-收口.md', rule: 'measuring', why: '派单早于规矩(同日上午)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-99-后台控制台全量扫描.md', rule: 'measuring', why: '派单早于规矩(同日)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-100-实机验收方法学更正.md', rule: 'measuring', why: '派单早于规矩(同日)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-101-排除名单改成下方列表.md', rule: 'measuring', why: '派单早于规矩(同日)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-102-生效值总览三项优化.md', rule: 'measuring', why: '派单早于规矩(同日)' },

  // ── liveEvidence(2026-09-10 起)── 7 张 = 装这条那天用它自己的口径跑出来的 offenders。
  // 101 / 102 写了列宽与 scroll.x,只缺行高;其余三维全缺。
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-03-服务端接入与配置面.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-04-玩家端支付流.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-03-玩家端展示同源与改名.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-100-实机验收方法学更正.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-101-排除名单改成下方列表.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-102-生效值总览三项优化.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-104-返水规则页切换自由保存时拦.md', rule: 'liveEvidence', why: '派单早于规矩' },

  // ── docWriteback(2026-09-10 起)── 11 张,同上口径。
  // 打码 task-04 第 3.3 节有一张「改哪份 | 写什么」表,但只列命中的、没有逐行勾过(无 ✅/❌),仍算缺。
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-03-服务端接入与配置面.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-04-玩家端支付流.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-06-轮询补单记付款人.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-01-纯层取数改当前配置.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-02-四个调用点接线与删冗余.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-03-玩家端展示同源与改名.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-04-收口.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-100-实机验收方法学更正.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-101-排除名单改成下方列表.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-102-生效值总览三项优化.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-104-返水规则页切换自由保存时拦.md', rule: 'docWriteback', why: '派单早于规矩' },

  // ── 战役「注单编号与状态」纳入扫描(2026-09-10,D-125 修好收口判定之后)──
  // 8 条 = 用守卫自己的口径跑出来的 offenders(留档 verify/task-11/C4-登记前守卫原始输出.log),与指挥官取证 ⑶ 逐条一致;
  // 同批 D-126 把玩家页扩到 src/app,新增 0 条。本战役收口时这 8 条留着即可,不必删(D-127)。
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-01-注单号纯层与生成器.md', rule: 'measuring', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-02-状态补待结算与状态词统一.md', rule: 'measuring', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-03-注单号落库与三条下注链路接号.md', rule: 'measuring',
    why: '派单早于规矩;在途不改派单。§4 证伪节 F1–F5 已覆盖两个方向,只是没用守卫认的词' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-10-T02收口.md', rule: 'measuring', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-02-状态补待结算与状态词统一.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-10-T02收口.md', rule: 'liveEvidence', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-01-注单号纯层与生成器.md', rule: 'docWriteback', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-02-状态补待结算与状态词统一.md', rule: 'docWriteback', why: '派单早于规矩' },

  // ── captureRegistry(2026-09-11 起,T13 / D-140)── 3 张 = 装这条那天用它自己的口径跑出来的 offenders
  // (留档 verify/task-13/C0-登记前守卫原始输出.log)。指挥官粗扫(全文 grep)是 4 张,差的是
  // 对账优化 task-01:它的 schema 写在「**读**:全仓只读(…)」之后,T12 的只读切割不算触碰 —— 那张单只写两份新文档,
  // 本来就不碰 schema,不是漏登。
  // 打码 task-04 写的是「`prisma/schema.prisma`(仅注释)」:「仅注释」在第 5 节、不在第 2 / 3 节,按宁可多红照样红。
  // 注单 task-03 第 2 节是「新建一个模型」+「不给已有表加列」—— 后一句是反话,正是这条规矩要抓的那张单(L-81 的来历)。
  { file: 'docs/campaigns/2026-09-02-法币充值支付/task-03-服务端接入与配置面.md', rule: 'captureRegistry', why: '派单早于规矩' },
  { file: 'docs/campaigns/2026-09-08-注单编号与状态/task-03-注单号落库与三条下注链路接号.md', rule: 'captureRegistry',
    why: '派单早于规矩;执行时撞红,PO 同意出界补登了 reporting.ts(L-81)' },
  { file: 'docs/campaigns/2026-09-09-打码实时读配置/task-04-收口.md', rule: 'captureRegistry', why: '派单早于规矩' },
];

// ── 判定层(纯函数,喂构造的文本;守卫不用真实 task 文件当唯一样本 —— 它们会变)────────

export function criteriaSection(text: string): string | null {
  // 标题形态实测 9 种(「## 4. 完成判据」「## 2. 完成判据逐条」「## 5. 完成判据(= 验收考纲)」…),只认「完成判据」四个字
  const m = /\n##[^\n]*完成判据[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(text);
  return m ? m[1] : null;
}
export function isMeasuringTask(text: string): boolean {
  return MEASURING.some((re) => re.test(text));
}
export function hasToolCriterion(section: string): boolean {
  return TOOL_CRITERION.some((re) => re.test(section));
}
/** 一张单的判定:null = 过;字符串 = 该补什么。 */
export function verdict(text: string): string | null {
  if (!isMeasuringTask(text)) return null;
  const sec = criteriaSection(text);
  if (sec === null) return '量测类任务没有「完成判据」一节';
  if (!hasToolCriterion(sec)) {
    return '量测类任务的完成判据里缺「先证明测量工具是对的」这一条 —— 报数的写「先解释这个数与已有数字的差」,装守卫的写「两个方向都要断」';
  }
  return null;
}

/** 按二级标题(`## `,不含 `###`)切节;`###` 小节留在所属那一节里。 */
export function sections(text: string): Array<{ title: string; body: string }> {
  const out: Array<{ title: string; body: string }> = [];
  let cur: { title: string; body: string } | null = null;
  for (const line of text.split('\n')) {
    const m = /^## (.*)$/.exec(line);
    if (m) {
      cur = { title: m[1], body: '' };
      out.push(cur);
    } else if (cur) {
      cur.body += `${line}\n`;
    }
  }
  return out;
}

/** 第 5 节「文件触碰面」的正文,已按行去掉「不碰 / 不许碰 / 不动」之后与「只读」标注的部分;没有这一节返回 null。 */
export function touchSurface(text: string): string | null {
  const sec = sections(text).find((s) => /文件触碰面/.test(s.title));
  if (!sec) return null;
  return sec.body.split('\n').map(stripNonTouch).join('\n');
}

/** (a) 触碰面有页面 / 组件 → 完成判据必须有实机证据条款。null = 过或不管;字符串 = 缺哪一维。 */
export function liveEvidenceVerdict(text: string): string | null {
  const surface = touchSurface(text);
  if (surface === null) return null;
  const needAdmin = ADMIN_UI.test(surface);
  const needPlayer = PLAYER_UI.test(surface);
  if (!needAdmin && !needPlayer) return null;
  const sec = criteriaSection(text);
  if (sec === null) return '触碰面含页面 / 组件,但没有「完成判据」一节 —— 实机证据条款无处可写';
  const missing: string[] = [];
  if (needAdmin) for (const [name, re] of ADMIN_EVIDENCE) if (!re.test(sec)) missing.push(`后台页·${name}`);
  if (needPlayer) for (const [name, re] of PLAYER_EVIDENCE) if (!re.test(sec)) missing.push(`玩家页·${name}`);
  if (missing.length === 0) return null;
  return `触碰面含${[needAdmin && '后台页', needPlayer && '玩家页'].filter(Boolean).join('与')},完成判据缺实机证据条款:${missing.join('、')}` +
    '(协议 §8.3 第 7 条:后台页实测列宽 / 横滚 / 行高,玩家页 375px 与桌面各一份)';
}

/** 第 2 / 3 节里有没有一张「文档回写」表:提到文档回写的那一行往下、下一个标题之前,有分隔行 + 至少一行带 ✅/❌ 的表体。 */
export function hasDocWritebackTable(text: string): boolean {
  for (const s of sections(text)) {
    if (!/^\s*[23][.、\s]|范围|交付物/.test(s.title)) continue;
    const lines = s.body.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!/文档回写/.test(lines[i])) continue;
      let sep = false;
      for (let j = i + 1; j < lines.length && !/^#{1,6} /.test(lines[j]); j++) {
        const l = lines[j].trim();
        if (/^\|[\s:|-]+\|$/.test(l) && l.includes('-')) sep = true;
        else if (sep && l.startsWith('|') && /[✅❌✔✘]/.test(l)) return true;
      }
    }
  }
  return false;
}

/** (b) 触碰面有 `src/` → 第 2 或第 3 节必须有「文档回写」表。 */
export function docWritebackVerdict(text: string): string | null {
  const surface = touchSurface(text);
  if (surface === null || !SRC.test(surface)) return null;
  if (hasDocWritebackTable(text)) return null;
  return '触碰面含 src/ 业务代码,但第 2 / 3 节没有「文档回写」表 —— 对照 CLAUDE.md 的 Doc Maintenance 表逐行勾过' +
    '(✅ 命中的写落到哪份文档 · ❌ 写为什么不命中);派单不列,执行会话就不会回写(L-72 / L-76)';
}

/**
 * (c) 的触发:第 5 节(已切掉「不碰 / 只读」)里出现 `prisma/schema.prisma`。
 * 只认这个文件名,不认裸 `prisma/` 目录:活战役里没有一张这样写;已收口的单里出现裸 `prisma/` 的,
 * 都在「**不许出现在提交里**:… `prisma/`」这种禁止清单里(返水按场馆定价 task-08 / task-14),
 * 而「不许出现」不在否定词表里 —— 认目录的话会红在正确的单上。本仓库的模型只住在 schema.prisma 一个文件里。
 */
const SCHEMA = /prisma\/schema\.prisma/;
/**
 * (c) 的通过之一:触碰面**点名**上报登记册。只列 `src/lib/` 目录不算 —— 这条规矩要的是指挥官想到了这一层,
 * 目录盖得住它不等于想到了它(法币充值支付 task-03 列的是 `src/lib/`(…),括号里没有 reporting)。
 * 写在「只读」之后的也不算(`touchSurface` 已切掉):只读的登记册登记不了归属。
 */
const REPORTING = /src\/lib\/reporting\.ts/;
/**
 * (c) 的通过之二:第 2 / 3 节正文里表态本单不新增模型。只给已有表加列时,`test/capture.test.ts` 按 model 查归属,
 * 已有的 model 早就登记过,不必动 `reporting.ts`。两种形状:
 *   ① 「不新增 / 不新建 / 不加 / 不建」+「模型 / model / 表」(中间可夹「任何 / 新的 / 数据库」);
 *   ② 「本单 / 本任务 / 本批 …… 只 / 仅 …… 加列」—— 必须挂在「本单」上:光秃秃的「只加列」多半是在谈一类单
 *      (「只加列的单请……」「只给已有表加列不需要登记归属」,本单派单第 2 节就这么写),不是在说本单。
 * 口径偏向宁可多红 —— 认不出就当没写。守卫红一次看得见;放过一张新建表的单,执行时才撞红、还得停下来问(T03 那次)。
 * 所以下面这些一律**不算**:
 *   · 「不给已有表加列」—— 反话:不动已有表,等于要新建(T03 第 2 节原文正是这句 + 新建模型);
 *   · 后面跟「的」(「不新增模型的单可以……」是在谈一类单)· 前面是「若 / 如果 / 假使 / 是」(条件句);
 *   · 「表」后面跟「格 / 头 / 单 / 述 / 达」(说的不是数据库表)· 「只加列」前面有「不 / 非」;
 *   · 引号 / 行内代码 / 围栏代码里的(先过 `stripMentions`):那是在**提到**这句表态(协议原文、本单派单都这么写),不是在**做**表态。
 */
const NO_NEW_MODEL: RegExp[] = [
  /(?<![若果如使是])不(?:新增|新建|新加|加|建)(?:任何)?(?:新的?)?(?:数据库?)?的?\s*(?:模型|model|表(?![格头单述达]))(?!的)/i,
  /本(?:单|任务|批)[^,，;；。\n]{0,20}?(?<![不非])(?:只|仅)[^,，;；。\n]{0,16}?加列(?!的)/,
];
/** 第 2 / 3 节:与 `hasDocWritebackTable` 同一个认法(标题以 2 / 3 开头,或含「范围」「交付物」)。 */
const SECTION_2_3 = /^\s*[23][.、\s]|范围|交付物/;

/** 第 2 / 3 节正文里有没有「本单不新增模型」这类表态(形状与不算的写法见 `NO_NEW_MODEL`)。 */
export function hasNoNewModelDeclaration(text: string): boolean {
  return sections(text).some((s) => SECTION_2_3.test(s.title) && NO_NEW_MODEL.some((re) => re.test(stripMentions(s.body))));
}

/** (c) 触碰面有 `prisma/schema.prisma` → 同时列 `src/lib/reporting.ts`,或第 2 / 3 节表态不新增模型。 */
export function captureRegistryVerdict(text: string): string | null {
  const surface = touchSurface(text);
  if (surface === null || !SCHEMA.test(surface)) return null;
  if (REPORTING.test(surface)) return null;
  if (hasNoNewModelDeclaration(text)) return null;
  return '触碰面改了 schema,但没列 `src/lib/reporting.ts`(新建的 model 必须登记上报归属,`test/capture.test.ts` 查);' +
    '只加列的单请在第 2 / 3 节写明『不新增模型』(直接写进正文 —— 引号或代码里的算「提到」,不算表态)';
}

const RULES: Record<Rule, { judge: (text: string) => string | null; clause: string }> = {
  measuring: { judge: verdict, clause: '协议 §3 第 4 条,L-38' },
  liveEvidence: { judge: liveEvidenceVerdict, clause: '协议 §8.3 第 7 条,L-76' },
  docWriteback: { judge: docWritebackVerdict, clause: 'CLAUDE.md Doc Maintenance,L-72 / L-76' },
  captureRegistry: { judge: captureRegistryVerdict, clause: '协议 §3 第 5 条 · test/capture.test.ts,L-81 / D-140' },
};

// ── 构造 fixture:两个方向各一 ─────────────────────────────────────────────────

const GOOD = `# T99 · 装一条守卫\n\n## 1. 背景\n要给 foo 装守卫。\n\n## 4. 完成判据\n1. 守卫**两个方向**都要断:拿掉已知实例必红,构造反例必红。\n2. typecheck 绿。\n\n## 5. 文件触碰面\ntest/foo.test.ts\n`;
const BAD_MISSING = `# T98 · 报个数\n\n## 1. 背景\n数一下全仓有多少处 X。\n\n## 4. 完成判据\n1. 回报里给出计数。\n2. typecheck 绿。\n\n## 5. 文件触碰面\ndocs/\n`;
const BAD_NO_SECTION = `# T97 · 改守卫\n\n## 1. 背景\n守卫要改。\n\n## 5. 文件触碰面\ntest/bar.test.ts\n`;
const NOT_MEASURING = `# T96 · 改一句文案\n\n## 1. 背景\n把「右下角」改掉。\n\n## 4. 完成判据\n1. 文案里不再出现方位词。\n`;

test('构造 fixture:完整的量测类单 → 过', () => {
  assert.equal(verdict(GOOD), null);
});
test('构造 fixture:量测类单缺测量工具判据 → 红,并说该补哪一条', () => {
  const v = verdict(BAD_MISSING);
  assert.ok(v && v.includes('先证明测量工具'), `应指出缺什么,得到:${v}`);
});
test('构造 fixture:量测类单连完成判据一节都没有 → 红', () => {
  assert.match(verdict(BAD_NO_SECTION) ?? '', /没有「完成判据」/);
});
test('构造 fixture:非量测类单 → 不管(别红在正确的东西上)', () => {
  assert.equal(verdict(NOT_MEASURING), null);
});
test('判据关键词表本身:每种形状各能被认出(改表时这条替你数)', () => {
  for (const s of ['两个方向都要断', '先解释这个数字差', '先证明测量工具是对的', '扫描面塌了要红', '数对不上要先解释']) {
    assert.ok(hasToolCriterion(s), `形状没被认出:${s}`);
  }
  assert.ok(!hasToolCriterion('typecheck 绿 · npm test 绿'), '普通判据不该被当成测量工具判据');
});

// ── 收口判定的构造 fixture(D-125):宣告 → 收口 · 条件 / 引用 / 没有 → 活的 ─────────────────

/** 拼一份最小 plan:目标一节 + 那一行 + 台账一节。 */
function plan(line: string): string {
  return `# 战役 · 构造\n\n## 1. 目标\n构造的。\n\n${line}\n\n## 2. 台账\n\n| 编号 | 事 |\n|---|---|\n| D-01 | 构造 |\n`;
}
/** 取证 ⑴ 里 8 个已收口战役的宣告写法,各一条(同形的也各留一条 —— 正文不同,且真实扫描是逐个断的)。 */
const DECLARATIONS: Array<[string, string]> = [
  ['供应商接入面 · 引用块 + 粗体 + 句号', '> **战役到此为止。** 十四张单全部终态,无一移交、无一砍掉。'],
  ['增长与忠诚修复 · 一级标题 + 收口日期括注', '# 🏁 战役到此为止(2026-09-05 收口)'],
  ['资金补验 · 粗体「这个战役」+ 句号', '**这个战役到此为止。** T01–T05 全部完成,两个关卡都出了报告并回填台账。'],
  ['法币余项 · 粗体「这个战役」+ 句号,行内另有粗体', '**这个战役到此为止。** T01 + T02 完成,**法币盘点 15 条至此全部处理完**'],
  ['游戏接入生产就绪 · 引用块 + 粗体 + 句号', '> **战役到此为止。** 全部 22 张任务单终态,块 A / B / C / D 四块全部交付并逐单核实。'],
  ['按形态扫全仓 · 句中,粗体收在句号之前', '> 开于 2026-09-07,**收口于 2026-09-10 —— 战役到此为止**。'],
  ['返水按场馆定价 · 引用块里的一级标题 + 收口日期括注', '> # 🏁 战役到此为止(2026-09-08 收口)'],
  ['系数按场馆定价 · 引用块 + 粗体 + 句号', '> **战役到此为止。** 五张单全部按提交核过,零返工。'],
];
for (const [name, line] of DECLARATIONS) {
  test(`收口判定 · 构造 fixture:宣告写法「${name}」→ 判收口`, () => {
    assert.equal(isClosedPlan(plan(line)), true, `宣告写法「${name}」(${line})应判收口,却被判成活战役`);
  });
}
const CONDITIONAL = '## 6. 收尾判据(战役到此为止时逐条核)';
test('收口判定 · 构造 fixture:条件句「## 6. 收尾判据(战役到此为止时逐条核)」→ 判活', () => {
  assert.equal(isClosedPlan(plan(CONDITIONAL)), false,
    `条件句「${CONDITIONAL}」是在说「收口那天要核什么」,不是宣告收口 —— 却被判成收口(D-125:整个战役的派单会一张不扫)`);
});
test('收口判定 · 构造 fixture:没有这句 → 判活', () => {
  assert.equal(isClosedPlan(plan('T01 进行中。')), false, '没有「战役到此为止」的 plan 被判成收口');
});
test('收口判定 · 构造 fixture:引号里提到这句(「战役到此为止」)→ 判活', () => {
  assert.equal(isClosedPlan(plan('收口那一轮明写「战役到此为止」,未完成项去向列清。')), false,
    '引号里的「战役到此为止」是在提到这句话,不是宣告 —— 却被判成收口');
});
test('收口判定 · 构造 fixture:行内代码里转述标题写法(`# 🏁 战役到此为止(…收口)`)→ 判活', () => {
  const row = '| D-125 | 已收口的战役正是把这句写成标题(`# 🏁 战役到此为止(…收口)`),照那样改会翻面。 | T11 |';
  assert.equal(isClosedPlan(plan(row)), false, '行内代码里转述的标题写法被当成了宣告 —— 本战役 plan 的 D-125 那一行就长这样');
});
/**
 * 本战役 plan 的 D-125 那一行,**原样照抄**(构造文本,不读真实文件)。本战役判活的回归保护靠这一条(D-127):
 * 原来那张在途战役名单会在本战役收口那天变红,撤掉了;而这一行同时含引号里的「战役到此为止」、
 * 引号里的条件句标题,和行内代码里的 `# 🏁 战役到此为止(…收口)` —— 后者紧跟左括号,正是宣告的收尾形状,
 * 引用一旦没抹掉,就会把一个活战役判成收口、派单一张不扫(静默方向)。
 */
const D125_ROW = '| **D-125** | **战役「收口了没有」的判定只认宣告句,不认条件句**(指挥官 2026-09-10 裁,推翻自己先前转述的「只认标题以外的行」)。`test/taskSpecCriteria.test.ts` 原判据是 plan.md 全文含「战役到此为止」即算收口 —— 本战役 plan 第 168 行是标题「## 6. 收尾判据(战役到此为止**时**逐条核)」,是条件句,于是整个战役被当成已收口、派单一张不扫(实测纳入后 4 张单 8 处红,含在途 T03)。 | 执行会话提的修法是「只认标题以外的行」,**取证当场推翻**:已收口的「增长与忠诚修复」`plan.md:243` 与「返水按场馆定价」`plan.md:11` 正是把这句写成标题(`# 🏁 战役到此为止(…收口)`),照那样改会把两个收口战役翻成活战役。判据改为「宣告 vs 条件」,谓词由执行会话定;硬约束:现存 8 个收口 plan 仍判收口 · 不许改 plan 措辞迁就判定(②ᵈ)。 | T11 §2 A | T11 执行会话 |';
test('收口判定 · 构造 fixture:原样照抄本战役 plan 的 D-125 那一行 → 判活(D-127:本战役判活的回归保护)', () => {
  assert.ok(D125_ROW.includes('`# 🏁 战役到此为止(…收口)`'),
    '照抄的 D-125 那一行里没有行内代码形态的「# 🏁 战役到此为止(…收口)」了 —— 这条 fixture 失去了它要钉的陷阱,按 plan 原文重新照抄');
  assert.equal(isClosedPlan(plan(D125_ROW)), false,
    '原样照抄的 D-125 那一行被判成了收口 —— 引号 / 行内代码里的转述被当成了宣告;真实的本战役会因此一张派单都不扫(D-125 的静默方向)');
});
test('收口判定 · 构造 fixture:围栏代码块里贴的取证输出 → 判活', () => {
  const fenced = '```\nplan.md:326:> **战役到此为止。** 十四张单全部终态\n```';
  assert.equal(isClosedPlan(plan(fenced)), false, '围栏代码块里贴的 grep 输出被当成了宣告');
});
test('收口判定 · 构造 fixture:条件句标题留着、收口时另写宣告 → 判收口(收口不必删那个标题)', () => {
  assert.equal(isClosedPlan(plan(`${CONDITIONAL}\n\n> **战役到此为止。** 全部终态。`)), true,
    '条件句与宣告并存时应判收口 —— 否则收口的指挥官得去改那个标题才能让判定翻面');
});

// ── (a)(b) 的构造 fixture ──────────────────────────────────────────────────────

/** 拼一张最小派单:第 2 节可写范围表态,第 3 节可带文档回写表,第 4 节写判据,第 5 节写触碰面。 */
function spec(o: { criteria: string; surface: string; deliverables?: string; extra?: string; scope?: string }): string {
  return `# T95 · 构造单\n\n## 1. 背景\n构造的。\n\n## 2. 范围 + 明确不做\n${o.scope ?? '只做这件。'}\n\n## 3. 交付物\n${o.deliverables ?? '见第 5 节。'}\n\n` +
    `## 4. 完成判据\n${o.criteria}\n\n## 5. 文件触碰面\n${o.surface}\n\n## 6. 规矩摘要\n${o.extra ?? '照抄。'}\n\n## 7. 验收方式\nPO 实机。\n`;
}
const DOC_TABLE =
  '### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过了一遍)\n\n| 回写表的行 | 命中? | 落到哪 |\n|---|---|---|\n' +
  '| 新增 / 改后台页面 → 实机验收 | ✅ | 见 §4 |\n| 玩家侧口径 → knowledge-base-player.md | ❌ | 玩家看不到 |\n';
const ADMIN_ALL = '1. 实机:各列实测列宽 + `scroll.x` + 行高是否一致,附数字。';
const PLAYER_ALL = '1. 实机:375px 与桌面各一份 DOM 证据或截图路径。';

test('(a) 构造 fixture:后台页触碰面 + 三维实机条款齐 → 过', () => {
  assert.equal(liveEvidenceVerdict(spec({ criteria: ADMIN_ALL, surface: '`src/app/admin/foo/FooClient.tsx`' })), null);
});
test('(a) 构造 fixture:后台页缺「行高」→ 红,且只点名行高', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. 实机:各列实测列宽 + 横滚。', surface: '`src/app/admin/foo/FooClient.tsx`' }));
  assert.ok(v && v.includes('后台页·行高'), `应点名缺「行高」,得到:${v}`);
  assert.ok(!v.includes('后台页·列宽') && !v.includes('后台页·横滚'), `已写的维度不该被报缺,得到:${v}`);
});
test('(a) 构造 fixture:后台页三维全缺 → 红,三维逐一点名', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/platform/bar/page.tsx`' }));
  for (const d of ['后台页·列宽', '后台页·横滚', '后台页·行高']) assert.ok(v && v.includes(d), `应点名缺「${d}」,得到:${v}`);
});
test('(a) 构造 fixture:`src/components/admin` 归后台那一档,不要求 375px', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/components/admin/index.tsx`' }));
  assert.ok(v && v.includes('后台页·列宽'), `后台组件应要求后台三维,得到:${v}`);
  assert.ok(!v.includes('玩家页·'), `后台组件不该要求玩家页证据,得到:${v}`);
});
test('(a) 构造 fixture:玩家页触碰面 + 375px 与桌面齐 → 过', () => {
  assert.equal(liveEvidenceVerdict(spec({ criteria: PLAYER_ALL, surface: '`src/app/(member)/vip/shared.tsx`' })), null);
});
test('(a) 构造 fixture:玩家页缺「桌面」→ 红,且只点名桌面', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. 实机:375px 截图一张。', surface: '`src/components/BonusPanel.tsx`' }));
  assert.ok(v && v.includes('玩家页·桌面'), `应点名缺「桌面」,得到:${v}`);
  assert.ok(!v.includes('玩家页·375px'), `已写的 375px 不该被报缺,得到:${v}`);
});
test('(a) 构造 fixture:两类页面都碰 → 两类条款都要', () => {
  const v = liveEvidenceVerdict(spec({ criteria: ADMIN_ALL, surface: '`src/app/admin/x.tsx` · `src/components/wallet/`' }));
  assert.ok(v && v.includes('玩家页·375px') && v.includes('玩家页·桌面'), `只写了后台条款,应报玩家页两维,得到:${v}`);
});
test('(a) 构造 fixture:触碰面只在「不碰」之后提到页面 → 不管(别红在正确的东西上)', () => {
  const surface = '只有 `docs/prd/`。**不碰** `src/app/admin/` `src/components/`。\n- **不许碰**:`src/app/(member)/`';
  assert.equal(liveEvidenceVerdict(spec({ criteria: '1. PRD 交 PO 审。', surface })), null);
});
test('(a) 构造 fixture:只碰接口与 lib → 不管(接口不是页面)', () => {
  assert.equal(liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/api/admin/foo/route.ts` · `src/lib/foo.ts`' })), null);
});

// ── 玩家页范围扩到 src/app(D-126)的构造 fixture ─────────────────────────────────

test('(a) 构造 fixture:`src/app` 下散落的玩家页(钱包)→ 要 375px 与桌面', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/wallet/deposit/page.tsx`' }));
  assert.ok(v && v.includes('玩家页·375px') && v.includes('玩家页·桌面'),
    `src/app/wallet/deposit/page.tsx 是玩家页,应要求 375px 与桌面两维,得到:${v}`);
  assert.ok(!v.includes('后台页·'), `玩家页不该要求后台三维,得到:${v}`);
});
test('(a) 构造 fixture:`src/app/api` 是接口不是页面 → 不管', () => {
  assert.equal(liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/api/foo/route.ts`' })), null);
});
test('(a) 构造 fixture:`src/app/admin` 只要后台三维,不要玩家两维', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/admin/x.tsx`' }));
  assert.ok(v && v.includes('后台页·列宽') && v.includes('后台页·横滚') && v.includes('后台页·行高'), `应要求后台三维,得到:${v}`);
  assert.ok(!v.includes('玩家页·'), `src/app/admin 不该被当成玩家页,得到:${v}`);
});
test('(a) 构造 fixture:`src/app/platform` 只要后台三维,不要玩家两维', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/platform/y.tsx`' }));
  assert.ok(v && v.includes('后台页·列宽') && v.includes('后台页·横滚') && v.includes('后台页·行高'), `应要求后台三维,得到:${v}`);
  assert.ok(!v.includes('玩家页·'), `src/app/platform 不该被当成玩家页,得到:${v}`);
});
test('(a) 构造 fixture:`src/app/(member)` 照旧要玩家两维', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/app/(member)/vip/page.tsx`' }));
  assert.ok(v && v.includes('玩家页·375px') && v.includes('玩家页·桌面'), `个人中心页应要求 375px 与桌面,得到:${v}`);
});

test('(b) 构造 fixture:碰 src/ + 第 3 节有逐行勾过的文档回写表 → 过', () => {
  assert.equal(docWritebackVerdict(spec({ criteria: ADMIN_ALL, surface: '`src/lib/foo.ts`', deliverables: DOC_TABLE })), null);
});
test('(b) 构造 fixture:碰 src/ 但没有文档回写表 → 红,并点名文档回写', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/lib/foo.ts`' }));
  assert.ok(v && v.includes('文档回写'), `应点名缺「文档回写」表,得到:${v}`);
});
test('(b) 构造 fixture:只在正文里提一句「文档回写」、没有表 → 红', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/lib/foo.ts`', deliverables: '文档回写照 CLAUDE.md 做。' }));
  assert.ok(v && v.includes('文档回写'), `一句话不算表,得到:${v}`);
});
test('(b) 构造 fixture:有表但一行都没勾(无 ✅/❌)→ 红', () => {
  const unticked = '### 文档回写\n\n| 回写表的行 | 落到哪 |\n|---|---|\n| flows.md | 悬单那节 |\n';
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/lib/foo.ts`', deliverables: unticked }));
  assert.ok(v && v.includes('文档回写'), `没勾过的表不算「逐行勾过」,得到:${v}`);
});
test('(b) 构造 fixture:表放在第 6 节而不在第 2 / 3 节 → 红', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`src/lib/foo.ts`', extra: DOC_TABLE }));
  assert.ok(v && v.includes('第 2 / 3 节'), `表必须在第 2 或第 3 节,得到:${v}`);
});
test('(b) 构造 fixture:不碰 src/(只碰 scripts/ docs/,或 src/ 只出现在「不碰」之后)→ 不管', () => {
  assert.equal(docWritebackVerdict(spec({ criteria: '1. 扫描器两个方向都要断。', surface: '`scripts/`(新增 1)· `docs/inventory/`(新增 1)。**不碰 `src/` `test/` `prisma/`。**' })), null);
});

// ── 「只读」标注(T12)的构造 fixture:只读路径不算 · 同一行的写入照样算 · 否定词照旧 ─────────

/**
 * 核销与台账 task-01 第 5 节的前三行,原样照抄(构造文本 —— 那张单已随 734e01d 撤除,不读真实文件)。
 * 只抄前三行:第 4 行那句说明写的是「本节不含 `src/` 写入」,「不含」不在否定词表里,不归「只读」这条管。
 */
const T12_SURFACE =
  '- **写**:`docs/inventory/`(两份新文件)· `docs/CHANGELOG.md`(一条)\n' +
  '- **只读**:`docs/inventory/` · `docs/reviews/` · `docs/releases/` · `docs/campaigns/` · `docs/handover-deployment.md` · `docs/archive/` · `prisma/schema.prisma` · `src/`(只 grep 取证)\n' +
  '- **不碰** `src/` 的任何写入,**不碰** `test/`,**不碰** `scripts/`';

test('(b) 构造 fixture:「**只读**:… `src/`(只 grep 取证)」→ 不算碰 src/', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '- **只读**:`docs/reviews/` · `prisma/schema.prisma` · `src/`(只 grep 取证)' }));
  assert.equal(v, null, `「只读」标注的 src/ 被当成了触碰 —— 只读取证的单被要求补文档回写表(T12),得到:${v}`);
});
test('(b) 构造 fixture:原样照抄核销与台账 task-01 第 5 节前三行 → 不管', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: T12_SURFACE }));
  assert.equal(v, null, `核销与台账 task-01 的「只读」行被当成碰了 src/(T12 要修的误判),得到:${v}`);
});
test('(b) 构造 fixture:「只 grep」「参照」与「只读」同义 → 不算碰 src/', () => {
  for (const line of ['只 grep `src/lib/`,确认没有调用方', '参照 `src/lib/fundsMath.ts` 的注释写法']) {
    assert.ok(!SRC.test(stripNonTouch(line)), `「${line}」里的 src/ 被当成了触碰 —— 只读类标注没被认出(T12)`);
  }
});
test('(b) 构造 fixture:混合行「只读 `docs/x.md`,改 `src/lib/y.ts`」→ 仍算碰 src/', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '只读 `docs/x.md`,改 `src/lib/y.ts`' }));
  assert.ok(v && v.includes('文档回写'), `混合行里「只读」之后的写入 src/ 被一起丢掉了 —— 只读段不许吞掉同一行的写入(T12 硬约束),得到:${v}`);
});
test('(b) 构造 fixture:混合行不带逗号「只读 `docs/x.md` 改 `src/lib/y.ts`」→ 仍算碰 src/', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '只读 `docs/x.md` 改 `src/lib/y.ts`' }));
  assert.ok(v && v.includes('文档回写'), `混合行里「只读」之后的写入 src/ 被一起丢掉了 —— 只读段要停在写入动词上(T12 硬约束),得到:${v}`);
});
test('(b) 构造 fixture:「(改只读)」是写入不是标注 → 后面的 src/ 照样算', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '`docs/x.md`(改只读)· `src/lib/y.ts`' }));
  assert.ok(v && v.includes('文档回写'), `「改只读」被当成了只读标注,吞掉了后面的 src/ —— 系数按场馆定价 task-03 第 5 节就是这种写法,得到:${v}`);
});
test('(b) 构造 fixture:只读之后接「不碰」→ 否定词照旧切到行尾', () => {
  const v = docWritebackVerdict(spec({ criteria: '1. typecheck 绿。', surface: '**只读**:`docs/`,**不碰** `src/` 的任何写入' }));
  assert.equal(v, null, `只读段之后的「不碰」没有照旧切到行尾 —— 否定词切割失效,得到:${v}`);
});
test('(a) 构造 fixture:后台页只出现在「只读」之后 → 不管', () => {
  const v = liveEvidenceVerdict(spec({ criteria: '1. PRD 交 PO 审。', surface: '只写 `docs/prd/`。**只读**:`src/app/admin/foo/FooClient.tsx` · `src/components/admin/`' }));
  assert.equal(v, null, `「只读」标注的页面被当成了触碰、被要求实机证据(T12),得到:${v}`);
});

// ── (c) 改 schema 须带上报登记册(T13 / D-140)的构造 fixture ───────────────────────────────

const SCHEMA_SURFACE = '`prisma/schema.prisma` · `src/lib/foo.ts`';
const PLAIN = '1. typecheck 绿。';

test('(c) 构造 fixture:触碰面改 schema、没列 reporting.ts、也没表态 → 红,并点名 src/lib/reporting.ts', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE }));
  assert.ok(v && v.includes('src/lib/reporting.ts') && v.includes('不新增模型'),
    `应点名缺 src/lib/reporting.ts,并告诉只加列的单怎么表态,得到:${v}`);
});
test('(c) 构造 fixture:触碰面同时列了 `src/lib/reporting.ts` → 过(「列了登记册就过」)', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: `${SCHEMA_SURFACE} · \`src/lib/reporting.ts\`` }));
  assert.equal(v, null, `列了 src/lib/reporting.ts 的单被判红 —— 「列了登记册就过」这一条失效,得到:${v}`);
});
test('(c) 构造 fixture:没列 reporting.ts,但第 2 节表态「本单不新增模型」→ 过(「表态不新增模型就过」)', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, scope: '只给 `User` 加一列 `foo`。本单**不新增模型**。' }));
  assert.equal(v, null, `第 2 节表态不新增模型的单被判红 —— 「表态不新增模型就过」这一条失效,得到:${v}`);
});
test('(c) 构造 fixture:表态写在第 3 节(「本单只给已有表加列」)→ 过', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, deliverables: '- 本单只给已有表 `Tenant` 加列 `foo`,不动别的。' }));
  assert.equal(v, null, `第 3 节「本单只给已有表加列」没被认成表态,得到:${v}`);
});
test('(c) 构造 fixture:`prisma/schema.prisma` 只出现在「不碰」之后 → 不管', () => {
  assert.equal(captureRegistryVerdict(spec({ criteria: PLAIN, surface: '`src/lib/foo.ts`。**不碰** `prisma/schema.prisma` `test/`。' })), null);
});
test('(c) 构造 fixture:`prisma/schema.prisma` 只出现在「只读」之后(对账优化 task-01 的写法)→ 不管', () => {
  const surface = '- **写**:`docs/inventory/audit-x.md`(仅这一个新文件);\n- **读**:全仓只读(重点:背景表所列文件、`prisma/schema.prisma`、`docs/flows.md`、';
  assert.equal(captureRegistryVerdict(spec({ criteria: PLAIN, surface })), null, '只读取证 schema 的单被当成了改 schema');
});
test('(c) 构造 fixture:触碰面没有 schema → 不管', () => {
  assert.equal(captureRegistryVerdict(spec({ criteria: PLAIN, surface: '`src/lib/foo.ts` · `test/foo.test.ts`' })), null);
});
test('(c) 构造 fixture:T03 的写法 ——「新建一个模型」+「不给已有表加列」→ 红(反话不是表态)', () => {
  const scope = '- 新建一个模型,建议名 `RoundNo`。\n- **不给已有表加列 / 唯一约束**;不改账本记账。';
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, scope }));
  assert.ok(v && v.includes('src/lib/reporting.ts'), `「不给已有表加列」被当成了不新增模型的表态 —— 放过了 T03 那张新建表的单,得到:${v}`);
});
test('(c) 构造 fixture:表态只写在引号 / 行内代码里 → 红(那是提到,不是表态)', () => {
  for (const scope of ['表态照协议写:「不新增模型」。', '表态照协议写:`不新增模型`。']) {
    const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, scope }));
    assert.ok(v && v.includes('src/lib/reporting.ts'), `「${scope}」里的引用被当成了表态,得到:${v}`);
  }
});
test('(c) 构造 fixture:表态写在第 6 节而不在第 2 / 3 节 → 红', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, extra: '本单不新增模型。' }));
  assert.ok(v && v.includes('第 2 / 3 节'), `表态必须在第 2 或第 3 节,得到:${v}`);
});
test('(c) 构造 fixture:reporting.ts 只出现在「只读」之后 → 红(只读的登记册登记不了归属)', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: '`prisma/schema.prisma`。**只读**:`src/lib/reporting.ts`(看清单长什么样)' }));
  assert.ok(v && v.includes('src/lib/reporting.ts'), `只读的 reporting.ts 被当成了列入触碰面,得到:${v}`);
});
test('(c) 构造 fixture:只列 `src/lib/` 目录、没点名 reporting.ts → 红', () => {
  const v = captureRegistryVerdict(spec({ criteria: PLAIN, surface: '`prisma/schema.prisma` · `src/lib/`(sgpay / deposits / scheduler)' }));
  assert.ok(v && v.includes('src/lib/reporting.ts'), `目录盖住了 reporting.ts 就被放过,得到:${v}`);
});
test('(c) 表态形状表本身:该认的认得出、不该认的认不出(改 NO_NEW_MODEL 时这条替你数)', () => {
  const judge = (s: string) => hasNoNewModelDeclaration(spec({ criteria: PLAIN, surface: SCHEMA_SURFACE, scope: s }));
  for (const s of ['本单不新增模型。', '不新增表。', '不新建任何表。', '不建新表。', '不新增数据库表。', '不新增 model。',
    '本单只给已有表加列。', '本单仅加列。', '本单只给 `User` 表加列。']) {
    assert.ok(judge(s), `表态没被认出:${s}`);
  }
  for (const s of ['**不给已有表加列 / 唯一约束**', '新建一个模型 `RoundNo`。', '本战役**不新增一次性运维动作**。', '本单不只加列。',
    '不新增表格。', '只加列的单请在第 2 / 3 节写明。', '只给已有表加列不需要登记归属。', '若不新增模型,则可以不列。',
    '不新增模型的单可以不列。']) {
    assert.ok(!judge(s), `不是表态,却被认成了表态:${s}`);
  }
});

// ── 真实扫描:活战役里的每张派单 ────────────────────────────────────────────────

function openCampaignTasks(): string[] {
  const tasks = repoFiles(/^docs\/campaigns\/[^/]+\/task-[^/]+\.md$/);
  // 前置断言(T08 · S-19):扫描面塌成 0 时,每条规则的「违规派单」都是空表 → 恒绿。
  // 文件里那条「前置:扫描面没塌」是另起一次遍历、抄了一份正则,只改这一行时它照样过线。
  // 已知实例取一张**已收口战役**的派单(收口的不会复活,文件不会再动),且是中文名路径 ——
  // 「中文路径让扫描面塌成 0」的那一族(scanFiles.ts 的 `-z`)正是这一处最该防的。
  assert.ok(tasks.length > 20, `前置断言:派单扫描面为空或塌了,只扫到 ${tasks.length} 张 task-*.md`);
  assert.ok(tasks.includes('docs/campaigns/2026-09-03-供应商接入面/task-01-数据模型与纯层.md'),
    '前置断言:扫描面里没有已收口战役的那张派单(中文名路径)—— 扫描面塌了');
  return tasks.filter((t) => {
    const plan = join(ROOT, t.split('/').slice(0, 3).join('/'), 'plan.md');
    return !existsSync(plan) || !isClosedPlan(readFileSync(plan, 'utf8'));
  });
}

/**
 * 已收口的战役,逐个一条断言(纪律 ②⁷:合成「至少有几个」的话,翻掉其中一个照样绿)。
 * 这张名单永远不用改:收口的战役不会复活;以后新收口的战役不进来,也不会让任何东西变红。
 * **在途战役不列名单**:列了的话它收口那天就红,而收口的指挥官写入面里没有测试文件(D-127)。
 * 「在途战役被判成收口」那个静默方向(D-125)由上面的构造 fixture 钉,其中一条原样照抄了本战役 plan 的 D-125 那一行。
 */
const CLOSED_CAMPAIGNS = [
  '2026-09-03-供应商接入面',
  '2026-09-04-增长与忠诚修复',
  '2026-09-04-资金补验',
  '2026-09-05-法币余项',
  '2026-09-05-游戏接入生产就绪',
  '2026-09-07-按形态扫全仓',
  '2026-09-07-返水按场馆定价',
  '2026-09-09-系数按场馆定价',
];

for (const c of CLOSED_CAMPAIGNS) {
  test(`真实扫描:已收口战役「${c}」判为收口`, () => {
    const plan = join(ROOT, 'docs/campaigns', c, 'plan.md');
    assert.ok(existsSync(plan), `${c}/plan.md 不在了 —— 目录改名或删了,改 CLOSED_CAMPAIGNS`);
    assert.ok(isClosedPlan(readFileSync(plan, 'utf8')),
      `「${c}」的 plan 里有「战役到此为止」的宣告,却被判成活战役 —— 收口判定认不出这种写法(改判定,不许改 plan 措辞迁就它)`);
  });
}
test('前置:扫描面没塌 —— 至少扫到一张派单(下限,不写等号)', () => {
  const all = repoFiles(/^docs\/campaigns\/[^/]+\/task-[^/]+\.md$/);
  assert.ok(all.length >= 1, `docs/campaigns 下一张 task-*.md 都没扫到 —— 扫描面塌了(repoFiles 的模式或路径变了?)`);
});

function offendersOf(rule: Rule): string[] {
  const exempt = new Set(GRANDFATHERED.filter((g) => g.rule === rule).map((g) => g.file));
  const offenders: string[] = [];
  for (const t of openCampaignTasks()) {
    if (exempt.has(t)) continue;
    const v = RULES[rule].judge(readFileSync(join(ROOT, t), 'utf8'));
    if (v) offenders.push(`${t}\n    → ${v}`);
  }
  return offenders;
}

test('活战役里的每张量测类派单,完成判据都含「先证明测量工具是对的」(登记豁免除外)', () => {
  const offenders = offendersOf('measuring');
  assert.deepEqual(offenders, [], `以下派单缺测量工具判据(${RULES.measuring.clause}):\n  ${offenders.join('\n  ')}`);
});

test('活战役里碰页面 / 组件的每张派单,完成判据都含实机证据条款(登记豁免除外)', () => {
  const offenders = offendersOf('liveEvidence');
  assert.deepEqual(offenders, [], `以下派单缺实机证据条款(${RULES.liveEvidence.clause}):\n  ${offenders.join('\n  ')}`);
});

test('活战役里碰 src/ 的每张派单,第 2 / 3 节都有「文档回写」表(登记豁免除外)', () => {
  const offenders = offendersOf('docWriteback');
  assert.deepEqual(offenders, [], `以下派单缺文档回写表(${RULES.docWriteback.clause}):\n  ${offenders.join('\n  ')}`);
});

test('活战役里改 schema 的每张派单,都列了 src/lib/reporting.ts 或在第 2 / 3 节表态不新增模型(登记豁免除外)', () => {
  const offenders = offendersOf('captureRegistry');
  assert.deepEqual(offenders, [], `以下派单改了 schema 却没带上报登记册(${RULES.captureRegistry.clause}):\n  ${offenders.join('\n  ')}`);
});

test('登记表自清洁:豁免的文件必须还在、且仍然缺那一条 —— 否则这一行该删', () => {
  const stale: string[] = [];
  for (const g of GRANDFATHERED) {
    const p = join(ROOT, g.file);
    if (!existsSync(p)) { stale.push(`${g.file} [${g.rule}](文件不在了)`); continue; }
    if (RULES[g.rule].judge(readFileSync(p, 'utf8')) === null) stale.push(`${g.file} [${g.rule}](已补上这一条,或已不归这一条管)`);
  }
  assert.deepEqual(stale, [], `GRANDFATHERED 里这些条目已过期,删掉:\n  ${stale.join('\n  ')}`);
});

test('登记表每条都写了理由,且同一张单同一条规矩只登记一次', () => {
  const seen = new Set<string>();
  for (const g of GRANDFATHERED) {
    assert.ok(g.why.trim().length >= 4, `${g.file} [${g.rule}] 的 why 太短 —— 写清为什么豁免`);
    const k = `${g.file}#${g.rule}`;
    assert.ok(!seen.has(k), `重复登记:${k}`);
    seen.add(k);
  }
});
