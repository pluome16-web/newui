#!/usr/bin/env node
// T06 · 决策去向逐条核(一次性核对脚本,不是守卫 —— 不进 test/,不进 npm scripts)。
//
// 做什么:把压缩前的 CLAUDE.md(基线提交 8384edbb)**机械**切成单元(段落 / 列表项 / 表格行 / 代码块),
// 每个单元在下面的 MAP 里必须恰好有一行,写明它是什么(决策 K / 事实指针 F / 纯叙述 N / 引导语 L)、
// 它的判据在新 CLAUDE.md 里靠哪几句话认出来(anchors)、叙述有没有搬进 decisions.md ADR-49(moved)。
//
// 为什么切单元要机械切:「决策有多少条」如果由我数,漏一条我自己也看不出来。
// 单元数与人的判断无关,MAP 漏一行 → 那个单元没人认领 → 当场红,并点名是哪一行。
//
// 用法:
//   node check-mapping.mjs                     核对(退出码 0 = 对得上)
//   node check-mapping.mjs --md > 表.md        同时产出对照表
//   node check-mapping.mjs --omit 25           证伪①:假装对照表漏了原 L25 那一条 → 必须红
//   node check-mapping.mjs --new <文件>        证伪②:拿一份删掉某条判据的 CLAUDE.md 副本来核 → 必须红
//
// 另核一件事(D-151 之后加):流程分档的定稿原文(任务单 §2,提交 SPEC_COMMIT)——表 10 行、
// A 档两条不许省、配套三条、「刻意不装机器判据」—— 必须逐字在新 CLAUDE.md 里(判据 6「一字不许删减」)。
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const BASE = '8384edbb';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const ROOT = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
const OLD = execSync(`git -C "${ROOT}" show ${BASE}:CLAUDE.md`, { encoding: 'utf8' });
const NEW = readFileSync(arg('--new') ?? `${ROOT}/CLAUDE.md`, 'utf8');
const DEC = readFileSync(`${ROOT}/docs/decisions.md`, 'utf8');
const OMIT = arg('--omit') ? Number(arg('--omit')) : null;
const MD = process.argv.includes('--md');

// ── 机械切单元(与判断无关)──────────────────────────────────────────────
function units(text, keepHead = false) {
  const L = text.split('\n');
  const out = [];
  let cur = null;
  let inCode = false;
  const push = () => { if (cur) out.push(cur); cur = null; };
  for (let i = 0; i < L.length; i++) {
    const line = L[i];
    const n = i + 1;
    if (/^```/.test(line)) {
      if (!inCode) { push(); inCode = true; cur = { start: n, end: n, kind: 'code', text: line }; }
      else { cur.end = n; cur.text += '\n' + line; inCode = false; push(); }
      continue;
    }
    if (inCode) { cur.end = n; cur.text += '\n' + line; continue; }
    if (/^\s*$/.test(line)) { push(); continue; }
    if (/^#{1,6} /.test(line)) { push(); out.push({ start: n, end: n, kind: 'heading', text: line }); continue; }
    if (/^\|\s*-/.test(line)) continue;
    if (/^\|/.test(line)) {
      push();
      out.push({ start: n, end: n, kind: /^\|\s*-/.test(L[i + 1] || '') ? 'thead' : 'row', text: line });
      continue;
    }
    if (/^\s*(?:-|\d+\.)\s/.test(line)) { push(); cur = { start: n, end: n, kind: 'item', text: line }; continue; }
    if (/^\s*>/.test(line) && !/^\s*>/.test(L[i - 1] || '')) { push(); cur = { start: n, end: n, kind: 'quote', text: line }; continue; }
    if (cur) { cur.end = n; cur.text += '\n' + line; } else cur = { start: n, end: n, kind: 'para', text: line };
  }
  push();
  return keepHead ? out : out.filter((u) => u.kind !== 'heading' && u.kind !== 'thead');
}
// 比较口径:去掉 `**`、引用前缀与全部空白(压缩主要是合并折行,这些不算内容)
const norm = (s) => s.replace(/\*\*/g, '').replace(/^\s*>\s?/gm, '').replace(/\s+/g, '');
const boldsOf = (t) => [...t.matchAll(/\*\*([^*]+?)\*\*/g)].map((m) => m[1]);

// ── MAP:每个单元一行 ────────────────────────────────────────────────────
// [原起始行, 类别, 新 CLAUDE.md 里认得出判据的句子[], 叙述是否搬进 ADR-49, 备注]
const MAP = [
  [3, 'K', ['本文件是路由器,不是图书馆', '不许删决策', '深度内容放 `docs/` 与 `.claude/rules/`;敏感目录的红线放该目录下的 `CLAUDE.md`'], true, '「只许往外搬」按 D-145 收紧为「只许压缩叙述、常驻规矩不许移出」;上限 200→190→200(D-151 修订)'],
  [9, 'F', ['多租户(SaaS)加密货币博彩平台', '功能完整、资金流端到端可验证的 MVP'], false],
  [14, 'K', ['新代码放哪:玩家页 `src/app/<page>/`', '数据模型 `prisma/schema.prisma`'], false],
  [19, 'K', ['第 0 步:先对齐需求,再动手 —— 拿专业判断反问,别闷头开发'], false],
  [21, 'K', ['默认由我替你决定了', '这里我是不是在替他做决定?'], true],
  [24, 'K', ['必须问(出现任一就不许挑一个"看起来合理的"默认值往下写)'], false],
  [25, 'K', ['范围 —— 只改这一处,还是同类全改?'], false],
  [26, 'K', ['归属 —— 新页面/新配置项挂在哪个菜单'], false],
  [27, 'K', ['口径 —— 金额/时间/计数怎么算'], false],
  [28, 'K', ['与既有冲突 —— 新需求与已实现的机制'], false],
  [29, 'K', ['真金 —— 任何影响发钱/扣钱/风控闸的默认值'], false],
  [31, 'K', ['不要问:有行业惯例或代码里已有先例的', '直接选定', '问题问得太碎和不问一样糟'], false],
  [34, 'L', ['怎么问:'], false],
  [35, 'K', ['一次问完,开工前问。半路不打断'], false],
  [36, 'K', ['给选择题不给问答题'], false],
  [37, 'K', ['不阻塞:不依赖答案的部分先做完'], false],
  [38, 'K', ['视为你已知情并拍板'], false],
  [40, 'K', ['先看文档再评估,别凭记忆动手', '全读=没人读'], true, 'D-151 起限定为 B / C 档(A 档免)'],
  [41, 'K', ['先看 `docs/change-map.md` — 要动哪几层'], false],
  [42, 'K', ['按它指到的层打开对应那份', '资金/隔离类 `flows.md` 必看'], false],
  [44, 'K', ['复杂/多层需求:PRD 审完才许动手', '跨 ≥3 层,或资金规则 / 对外对接 / 商务条款', '层 = schema / 服务 / 接口 / UI', '发给用户审', '等审期间只许做不依赖 PRD 结论的准备', '用户说"开工"指的是批当前拿到的东西,不是预支后面所有环节', '动手前过一遍 `.claude/rules/change-discipline.md`', '改了写入点,先列消费方'], true, '一段含 5 条决策,各有一句 anchor;「复杂」的判定并进分档表 C 列(D-151 加了「新增 schema 模型」),PRD 与 change-discipline 限定为 C 档'],
  [53, 'L', ['改动后(及时同步文档,否则文档变误导):'], false],
  [54, 'K', ['按下方 Doc Maintenance 表回写受影响文档', '每次迭代追加一条 `docs/CHANGELOG.md`'], false, 'D-151 起 A 档只回单一事实源、免 CHANGELOG'],
  [55, 'K', ['betting 与 betting_test 两库都 `db push`'], false],
  [59, 'K', ['前提:现在没有真实用户、没有老系统要迁。', '上线后此节要重新评估'], false],
  [61, 'K', ['不预先造迁移设施。直接改。', '存量有多少行?开关谁来开?什么时候开?', '答不上来就不建'], true],
  [65, 'K', ['例外(仍要小心):虽然没有老系统,但有真实的账本与订单数据。', '"不建迁移设施" ≠ "不管存量数据"'], false],
  [67, 'K', ['配置入口与执行代码同批交付。', '少任何一半都不许合入', '假配置面'], false],
  [70, 'K', ['实机验收提前到每个功能点做完时'], true],
  [76, 'N', ['合入清单(每个功能点做完时当场过一遍,不要攒到最后'], true, '营销那轮的叙述,整段进 ADR-49;「当场过」这一决定留在小节标题'],
  [79, 'K', ['钱会不会重复发?'], false],
  [80, 'K', ['换个租户会不会串?'], false],
  [81, 'K', ['运营点得到吗?'], false],
  [82, 'K', ['失败了有信号吗?'], false],
  [83, 'K', ['这个字段真的有人读吗?'], false],
  [85, 'K', ['五条都过不了不许合入', '接受了什么风险'], false],
  [89, 'K', ['读者是产品负责人,不是这份代码的作者。', '知道业务、不记得实现'], false],
  [91, 'K', ['先说结果和影响,再说怎么做的', '什么变了 · 对运营/玩家意味着什么', '文件名、函数名、字段名是证据'], false],
  [93, 'K', ['需要你做的事单独成节、放最后、标题固定「需要你定 / 需要你操作」', '这一轮没有,就明写"这轮不用你做什么"'], false],
  [96, 'K', ['不用技术事实代替业务事实'], false],
  [98, 'K', ['术语第一次出现给一句人话', '不能当句子的主语'], false],
  [100, 'K', ['表格用来对照事实'], false],
  [101, 'K', ['验证结论一行说完:绿/红 + 关键数字'], false],
  [102, 'K', ['每轮汇报带「自曝」:这一轮我踩的坑/犯的错,有就写,没有就明写「这轮没有」', '自曝率下降是危险信号'], true],
  [104, 'K', ['思考过程同理'], false],
  [108, 'K', ['做模块期间,每次回复末尾固定带一张进度表', '与「需要你定」并列,放在它之前'], true],
  [113, 'K', ['已完成(逐项列,每项一句业务语言的结果'], false, '表格行改写成一行四段'],
  [114, 'K', ['进行中(当前这一项做到哪了)'], false, '同上'],
  [115, 'K', ['未开始(还剩什么,标出卡在别人手里的'], false, '同上'],
  [116, 'K', ['下一步(就一件事 —— 我接下来要做的那件'], false, '同上'],
  [118, 'L', [], false, '引导语「三条规矩:」删掉,三条本身原样保留(见原 L119/121/122)'],
  [119, 'K', ['粒度对齐产品,不对齐任务清单'], false],
  [121, 'K', ['"卡在对方手里"必须显式标出'], false],
  [122, 'K', ['模块结束的那一轮要说清"这个模块到此为止"', '它留下的未做项'], false],
  [127, 'F', ['Next.js 14 App Router + TypeScript(前后端一体)'], false],
  [128, 'F', ['PostgreSQL + Prisma(ORM)'], false],
  [129, 'F', ['Tailwind CSS + Aurora Glass 设计系统(液态玻璃·昼夜双模式);后台:Ant Design 5'], false],
  [130, 'F', ['zod(校验)、bcryptjs(密码)、不可逆 token + httpOnly Cookie(会话)'], false],
  [131, 'F', ['node:crypto(HMAC-SHA256 可证明公平)'], false],
  [133, 'L', ['Do NOT introduce unless explicitly requested:'], false],
  [134, 'K', ['浮点/`number` 参与金额运算 —— 金额一律 BigInt 最小单位'], false],
  [135, 'K', ['玩家端引入 antd 或任何组件库'], false],
  [136, 'K', ['CSS-in-JS / styled-components —— 全站 Tailwind'], false],
  [137, 'K', ['Redux / 其他状态管理库'], false],
  [138, 'K', ['绕过 `tenantId` 的查询 —— 所有授权后数据必须租户作用域'], false],
  [139, 'K', ['同时运行 `next dev` 与 `next start`'], false],
  [143, 'F', ['`npm run dev`(http://localhost:3000,会写 `.next`,勿与 prod 并存)', '`npm run typecheck`(tsc --noEmit)', '`npm test`(', '`npm run build`(prisma generate + next build)', '`npm run start`(生产服务)', '`npm run seed`(种子数据)', '`npx prisma db push`(同步 schema,开发)', '`npm run docs:sync`(重生成 data-model/modules 的 AUTO 清单块,prebuild 自动跑)', '`npm run docs:check`(校验清单块是否与代码一致,漂移则非 0;Stop hook 自动跑)'], false, '代码块改成三行分组;`npm test` 注释从「纯逻辑单测(money/…)」更正为「全量单测 + 源码守卫」'],
  [155, 'F', ['预览(dev)后要恢复 prod'], false],
  [157, 'F', ['入口:玩家端 `/`、`/login`'], false],
  [161, 'K', ['金额:只用 BigInt 最小单位;禁止 `number`/`parseFloat` 参与金额计算'], false],
  [162, 'K', ['隔离:授权后查询必须带租户作用域'], false],
  [163, 'K', ['账本:余额变动只能经 `postJournal`'], false],
  [164, 'K', ['API:响应用 `src/lib/api.ts` 的 BigInt 安全序列化'], false],
  [165, 'K', ['玩家端:颜色用 `--au-*` 令牌(不写裸十六进制)'], false],
  [166, 'K', ['TypeScript:named export 优先(路由文件除外);禁止 `any`'], false],
  [167, 'K', ['注释只在意图不明显时写;不留注释掉的代码或 `console.log`'], false],
  [171, 'L', ['接到新需求,按此顺序查:'], false],
  [172, 'K', ['产品要做成什么 + 据此怎么判断:`docs/product-goals.md`(新会话第一份读的'], false],
  [173, 'K', ['交接 / 首次部署 / 运维动作清单:`docs/handover-deployment.md`(新人第一份读的', '还没有的运维基建'], false],
  [174, 'K', ['全貌 + 功能状态(唯一来源):`docs/product-architecture.md`'], false],
  [175, 'K', ['功能清单(端/模块/功能一览,Excel):`docs/features.xlsx` —— 自动生成', '自己跑 `npm run features` 并把 xlsx 一起提交'], false],
  [176, 'F', ['运行时链路 + 账本效果:`docs/flows.md`'], false],
  [177, 'F', ['代码在哪(模块→文件):`docs/modules.md`'], false],
  [178, 'F', ['要动哪几层 + 连带项(防漏):`docs/change-map.md`'], false],
  [179, 'F', ['数据模型/枚举/约束:`docs/data-model.md`'], false],
  [180, 'F', ['写 PRD:复制 `docs/prd/_template.md`'], false],
  [181, 'K', ['模块盘点的产出必须落成文件', '问题清单逐条编号、含未修项', '定稿即冻结,守卫豁免此前缀', '项目全景页 `docs/inventory/overview-2026-09-10.html`', '仍在 `docFacts` 扫描面内,不豁免'], true],
  [186, 'K', ['多任务战役(拆解/派单/裁决):`docs/commander-protocol.md`', '单任务不开,直接开执行会话', '压成战役令草稿', '自动派单模式'], false],
  [190, 'K', ['关卡验收(让「我做完了」不再自动生效)', '新开一个干净会话', '日常迭代不走这套', '不建 PROTOCOL/PITFALLS/STATE'], false],
  [194, 'K', ['部署形态与凭据:`docs/deployment-modes.md`', '2026-08-27 起 backlog.md 已并入它,只此一份计划源'], false],
  [196, 'F', ['出事时按顺序做什么:`docs/incident-runbook.md`'], false],
  [197, 'K', ['生产就绪基线(15 维 · 三档生效轴)', '涉及生产就绪的修复收尾时凭证据回填档位'], false],
  [199, 'L', ['参考与运维:'], false],
  [200, 'K', ['`docs/integrations.md`(三方接入手册:接入缝/上线动作/坑,不写状态)'], false],
  [201, 'F', ['AI 客服知识库源文 `docs/knowledge-base-player.md`'], false],
  [202, 'K', ['后台页动手前看 admin-design'], false],
  [204, 'F', ['敏感目录有本地 `CLAUDE.md`,编辑时自动加载:', '`src/lib/`(资金/认证)'], false],
  [209, 'K', ['提交只 `git add` 自己动过的路径;禁 `git add -A` / `git add .`', '不认识的路径不碰'], true],
  [211, 'K', ['验收窗口不要求全体停工 —— 承重的是「终点哈希写死」', '与判定面无交集的线照常提交、照常派单', '文件触碰面与判定面相交', '要回执', '未确认送达'], true, '2026-09-08 勘误整段进 ADR-49;「改了被指向的文档要回来核指针」提成本文件头部一句'],
  [222, 'K', ['报「推没推」前先 `git fetch`'], false],
  [223, 'K', ['验证与证伪一律在独立 worktree 做;主工作树里别人的在途文件一个都不许动 —— 含 `git stash`', '`git worktree add --detach <临时目录> <提交>`', '不要动主树'], true],
  [229, 'K', ['跑 `db push` 前先确认 `prisma/schema.prisma` 没有别人在途的改动'], true],
  [232, 'K', ['证伪期间用备份临时覆盖 `prisma/schema.prisma` 的那几秒里,绝不跑 `db push`/`generate`', '库不会跟着恢复'], true],
  [235, 'K', ['收尾判据红了先查是不是自己造成的', '那种不修也不 `docs:sync`'], false],
  [240, 'K', ['绝不重置或对 `betting`(生产)库跑破坏性迁移'], false],
  [241, 'K', ['绝不把密钥(如 `CRYPTOGAME_SECRET_KEY`、`AUTH_SECRET`)写进代码'], false],
  [242, 'K', ['涉及资金/认证/迁移的改动,先看对应敏感目录的 `CLAUDE.md` 与 rule,再动手'], false],
  [246, 'L', ['完成改动后,按下表回写相关文档'], true, '「如曾经停在 P2 的 README」进 ADR-49'],
  [250, 'K', ['`prisma/schema.prisma`(模型/字段/枚举)|`docs/data-model.md`、`docs/architecture.md`、必要时 `prisma/CLAUDE.md`'], false],
  [251, 'K', ['新增/改业务流程或账本副作用|`docs/flows.md`'], false],
  [252, 'K', ['新增模块 / 新文件落点|`docs/modules.md`'], false],
  [253, 'K', ['新增功能 / 阶段推进 / 桩→真实|`docs/product-architecture.md`(状态唯一来源)、`docs/integrations.md`'], false],
  [254, 'K', ['新增/改已实现功能|在 `docs/features.gen.py` 的 `ROWS` 加/删一行', '然后跑 `npm run features`,把重生成的 `docs/features.xlsx` 一起提交'], true],
  [255, 'K', ['改了"加功能要动哪几层"的约定|`docs/change-map.md`'], false],
  [256, 'K', ['充值/提现/账本/隔离逻辑(`src/lib/*`)|`docs/flows.md` + 对应 `.claude/rules/*`'], false],
  [257, 'K', ['玩家端设计 token / 组件原语|`.claude/rules/frontend-aurora.md` + `docs/design-system.md`(唯一事实源)'], false],
  [258, 'K', ['命令、dev/prod 流程、部署|`docs/operations.md`、本文件 Commands 段'], false],
  [259, 'K', ['新增 npm 脚本 / 常驻进程 / 一次性或周期性运维动作 / 新的 env 配置项', '任何加了「人必须记得去做的一步」的功能都要更新它'], true],
  [260, 'K', ['新增/改后台页面|按 `docs/operations.md`「后台页面的实机验收」跑一遍浏览器实机'], false],
  [261, 'K', ['必须打开玩家活动页 `/promotions` 看一眼'], true],
  [262, 'K', ['每次迭代发布|`docs/CHANGELOG.md`'], false],
  [263, 'K', ['玩家侧规则 / 状态词 / 充提·活动条款', 'AI 拿旧规则跟玩家说话', '不写具体数值'], false],
  [264, 'K', ['每次推远端', 'npm run release:notes -- --from <目标机器现在跑的提交>', '推之前生成', '给运维照着发布的', '由脚本从 git 差异算出来', '发布路径按 Fly 写', '先对齐数据库、再发代码', '不带 `--accept-data-loss`', '别把本地 `npm run deploy` 写进给运维的文档'], true],
  [266, 'K', ['如果一个新人读了旧文档会被误导,就必须更新。'], false],
  [268, 'L', ['防漂护栏(已装,别绕过):'], false],
  [269, 'K', ['可推导事实自动生成', '别手写计数'], false],
  [270, 'K', ['单一事实源', 'PRD 定稿即冻结'], false],
  [271, 'K', ['收尾判据:改完 = `npm run typecheck && npm test` 绿'], false, '一字未动(T03 已取消,这一行不在本单改动面)'],
  [275, 'K', ['跨会话记忆在用户级', '个人偏好与本地覆盖写 `CLAUDE.local.md`'], false],
].filter(([start]) => start !== OMIT);

// 新 CLAUDE.md 里**原文没有**的内容(不是搬运,是本单新增)——单列,免得混进「决策条数」里凑数。
// adr:它的来历在 ADR-49 里靠哪句话认出来(null = 只是指向既有规矩,无需来历)
const NEW_CONTENT = [
  { what: '文件头:叙述与勘误的去处(ADR-49)', anchor: '规矩背后的事故叙述与勘误在 `docs/decisions.md` ADR-49', adr: '### ADR-49 ·' },
  { what: '文件头:改了被指向的文档要回来核指针(原 L211 勘误的结论,提到头部常驻)', anchor: '改了被本文件指向的文档,回来核这里的指针', adr: '危险的是路由器这一侧' },
  { what: '守卫退休条款:只认两条判据(D-143)', anchor: '退休只认两条判据', adr: '#### 守卫退休条款的来历' },
  { what: '守卫退休条款:「很久没红过」不是理由(D-143)', anchor: '「很久没红过」不是退休理由', adr: '「很久没红过」不作为退休理由' },
  { what: '守卫退休条款:两条之外的删除按 ②ᵈ(指向既有规矩)', anchor: '两条之外的删除、或为了让红变绿去删', adr: null },
  { what: '流程分档:原则句(验证一律三绿,贵的是流程)(D-151)', anchor: '分档省的是「动手前的流程」,不是「验证」', adr: '#### 流程分档的来历' },
  { what: '流程分档:定稿表 + A 档两条不许省 + 配套三条 + 刻意不装机器判据(D-151,逐字核见下方)', anchor: '两条「要」在 A 档不许省', adr: '#### 流程分档的来历' },
  { what: '流程分档:改规矩本身怎么定档(D-151)', anchor: '改规矩本身怎么定档', adr: '新增「改规矩本身怎么定档」' },
  { what: '改动后 / Doc Maintenance 表:A 档只回单一事实源、免 CHANGELOG(D-151)', anchor: 'A 档只回单一事实源那一份', adr: null },
];

// ── 流程分档:D-151 定稿原文必须逐字进 CLAUDE.md(判据 6「一字不许删减」)────────────
const SPEC_COMMIT = '07f72f7b';
const SPEC = execSync(`git -C "${ROOT}" show ${SPEC_COMMIT}:"docs/campaigns/2026-09-11-开发速度优化/task-06-CLAUDEmd瘦身与流程分档.md"`, { encoding: 'utf8' });
const su = units(SPEC, true);
const theadIdx = su.findIndex((u) => u.kind === 'thead' && u.text.includes('A · 文案 / 单文件'));
const tierRows = [];
for (let i = theadIdx + 1; theadIdx >= 0 && i < su.length && su[i].kind === 'row'; i++) tierRows.push(su[i]);
const specStarting = (p) => su.find((u) => norm(u.text).startsWith(norm(p)))?.text ?? null;
const noGuardUnit = su.find((u) => u.text.includes('按本仓库「同一形态第二次出现就升级成机器判据」的规矩'));
const TIER = [
  ['表头', theadIdx >= 0 ? su[theadIdx].text : null],
  ...tierRows.map((u) => [`表格行「${u.text.split('|')[1].replace(/\*\*/g, '').trim()}」`, u.text]),
  ['A 档不许省 · 全量测试', specStarting('- **A 档必须跑全量测试**')],
  ['A 档不许省 · 实机', specStarting('- **A 档不许免实机**')],
  ['配套 1 · 拿不准就升一档', specStarting('1. **拿不准就升一档。**')],
  ['配套 2 · 中途当场升档', specStarting('2. **中途发现要动第二层')],
  ['配套 3 · 回报第一句声明档位', specStarting('3. **档位由执行会话在回报第一句声明')],
  ['刻意不装机器判据', noGuardUnit ? noGuardUnit.text.slice(noGuardUnit.text.indexOf('按本仓库')) : null],
];

// ── 核对 ────────────────────────────────────────────────────────────────
const errs = [];
const us = units(OLD);
const byStart = new Map(us.map((u) => [u.start, u]));
const mapped = new Map(MAP.map((r) => [r[0], r]));
if (mapped.size !== MAP.length) errs.push('MAP 里有重复的原起始行');
for (const u of us) if (!mapped.has(u.start)) errs.push(`原 L${u.start} 没有去向(${u.text.split('\n')[0].slice(0, 40)}…)`);
for (const [s] of MAP) if (!byStart.has(s)) errs.push(`MAP 里的原 L${s} 不是任何单元的起始行`);

const adrAt = DEC.indexOf('### ADR-49 ·');
if (adrAt < 0) errs.push('decisions.md 里没有 ADR-49');
const ADR = adrAt < 0 ? '' : DEC.slice(adrAt);
const newLines = NEW.split('\n');
const nNew = norm(NEW);
const nAdr = norm(ADR);
const whereInNew = (a) => {
  const na = norm(a);
  for (let i = 0; i < newLines.length; i++) if (norm(newLines[i]).includes(na)) return i + 1;
  return nNew.includes(na) ? -1 : 0; // -1:跨行命中;0:不在
};
const sectionOf = (line) => {
  for (let i = line - 1; i >= 0; i--) if (/^#{2,3} /.test(newLines[i])) return newLines[i].replace(/^#+\s*/, '').replace(/[((].*$/, '');
  return '文件头';
};

const rows = [];
let kBefore = 0;
let kAfter = 0;
for (const [start, cls, anchors, moved, note] of MAP) {
  const u = byStart.get(start);
  if (!u) continue;
  if (cls === 'K') kBefore++;
  const hits = anchors.map((a) => [a, whereInNew(a)]);
  const lost = hits.filter(([, w]) => w === 0).map(([a]) => a);
  if (lost.length) errs.push(`原 L${start}(${cls})的判据在新 CLAUDE.md 里找不到:${lost.join(' / ')}`);
  if ((cls === 'K' || cls === 'F') && anchors.length === 0) errs.push(`原 L${start} 是 ${cls},却没写判据落点`);
  if (cls === 'N' && !moved) errs.push(`原 L${start} 是纯叙述,必须搬进 ADR-49`);
  if (moved && !ADR.includes(u.text)) errs.push(`原 L${start} 标了「叙述进 ADR-49」,但 ADR-49 里没有这段原文(逐字比对)`);
  if (moved && cls !== 'N' && start !== 3) {
    const marked = hits.some(([, w]) => w > 0 && newLines[w - 1].includes('〔ADR-49〕'));
    if (!marked) errs.push(`原 L${start} 的叙述搬走了,但新 CLAUDE.md 那几行没有「〔ADR-49〕」出处标记`);
  }
  if (cls === 'K' && lost.length === 0) kAfter++;
  const lines = hits.map(([, w]) => w).filter((w) => w > 0);
  const at = lines.length ? `${sectionOf(lines[0])} · L${[...new Set(lines)].join('/')}` : '—';
  rows.push({ start, end: u.end, cls, head: u.text.split('\n')[0], at, moved, note });
}

// 加粗是原作者自己标的重点:每一处都必须还在(新 CLAUDE.md 或 ADR-49 原文里)
const lostBold = [];
for (const u of us) for (const b of boldsOf(u.text)) if (!nNew.includes(norm(b)) && !nAdr.includes(norm(b))) lostBold.push(`原 L${u.start}「${b}」`);
if (lostBold.length) errs.push(`加粗重点丢了 ${lostBold.length} 处:${lostBold.join(';')}`);

for (const c of NEW_CONTENT) {
  c.line = whereInNew(c.anchor);
  if (c.line === 0) errs.push(`新增内容「${c.what}」在新 CLAUDE.md 里找不到`);
  if (c.adr && !ADR.includes(c.adr)) errs.push(`新增内容「${c.what}」的来历在 ADR-49 里找不到(${c.adr})`);
}

// 反向:新 CLAUDE.md 每个〔ADR-49〕标记都得对应一条真的搬了叙述的规矩,或一条登记过的新增内容
const movedAnchors = MAP.filter((r) => r[3]).flatMap((r) => r[2].map(norm));
const newAnchors = NEW_CONTENT.filter((c) => c.adr).map((c) => norm(c.anchor));
newLines.forEach((l, i) => {
  if (l.includes('〔ADR-49〕') && ![...movedAnchors, ...newAnchors].some((a) => norm(l).includes(a))) errs.push(`新 CLAUDE.md L${i + 1} 有〔ADR-49〕标记,却没有对应的搬走叙述`);
});

if (kBefore !== kAfter) errs.push(`决策条数对不上:改前 ${kBefore} 条,改后找得到判据的 ${kAfter} 条`);

if (tierRows.length !== 10) errs.push(`定稿表应有 10 行,实取 ${tierRows.length} 行 —— 取数塌了,分档核对不可信`);
const tierMiss = [];
for (const [what, text] of TIER) {
  if (!text) errs.push(`定稿原文里找不到「${what}」—— 取数锚点失效`);
  else if (!nNew.includes(norm(text))) tierMiss.push(what);
}
for (const w of tierMiss) errs.push(`分档定稿「${w}」没有逐字进新 CLAUDE.md`);
const tierOk = TIER.filter(([, t]) => t).length - tierMiss.length;
const count = (c) => MAP.filter((r) => r[1] === c).length;

if (MD) {
  const esc = (s) => s.replace(/\|/g, '\\|');
  const out = [
    `单元数(机械切分)${us.length} · 决策 K ${count('K')} · 事实/指针 F ${count('F')} · 纯叙述 N ${count('N')} · 引导语 L ${count('L')}`,
    '',
    '| 原行 | 类 | 原文首行(截断) | 判据现在在哪(新 CLAUDE.md 节 · 行) | 叙述进 ADR-49 | 备注 |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| L${r.start}${r.end > r.start ? `–${r.end}` : ''} | ${r.cls} | ${esc(r.head.replace(/\*\*/g, '').slice(0, 42))}… | ${esc(r.at)} | ${r.moved ? '✅' : ''} | ${esc(r.note ?? '')} |`),
    '',
    `**本单新增、原文里没有的内容**(${NEW_CONTENT.length} 处,不计入决策条数):`,
    '',
    '| 新增了什么 | 在新 CLAUDE.md 哪 | 来历 |',
    '|---|---|---|',
    ...NEW_CONTENT.map((c) => `| ${esc(c.what)} | ${c.line > 0 ? `${esc(sectionOf(c.line))} · L${c.line}` : '—'} | ${c.adr ? 'ADR-49' : '既有规矩'} |`),
    '',
    `**流程分档定稿原文逐字核对**(任务单 §2 @ \`${SPEC_COMMIT}\`,${tierOk}/${TIER.length} 逐字在新 CLAUDE.md):`,
    '',
    '| 定稿里的哪一块 | 逐字在 |',
    '|---|---|',
    ...TIER.map(([w, t]) => `| ${esc(w)} | ${t && !tierMiss.includes(w) ? '✅' : '❌'} |`),
  ];
  console.log(out.join('\n'));
}
console.error(`单元 ${us.length} · MAP ${MAP.length} · 决策 改前 ${kBefore} / 改后 ${kAfter} · 分档定稿 ${tierOk}/${TIER.length} 逐字在 · 新 CLAUDE.md ${newLines.length - (NEW.endsWith('\n') ? 1 : 0)} 行`);
if (errs.length) { console.error(`❌ 对不上 ${errs.length} 处:\n- ` + errs.join('\n- ')); process.exit(1); }
console.error('✅ 逐条对得上');
