import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAPTURE_EXCLUDED_TABLES, CAPTURE_INCLUDED_TABLES } from '../src/lib/reporting';
import { regionFrom } from './sliceAt';

// 战役「风控与审计整改」TS1 新增的两张表的结构守卫。
//
// 这两张表**本单里没有任何消费方**(写它们的代码在 T36 / T51 两张单上),所以此刻
// typecheck 不看它们、E2E 碰不到它们 —— 结构写错的唯一信号就是这里。等代码单落地之后
// 再回头改结构的代价要高得多(那时库里已有行)。
//
// ── 为什么每条断言都写成「纯函数吃一段 schema 文本」而不是直接 assert 仓库内容 ──────
// 纪律 ②′ 要求守卫写完当场证伪,而「拿掉修复必红」这件事如果只能靠改仓库文件来演示,
// 下一个人就没有任何**留在代码里**的证据说明它真的会红。所以判定收进
// `auditTwoNewTables` / `auditCaptureSides` 两个纯函数:下面既喂真 schema(必须零问题),
// 也喂**故意缺一项的伪造文本**(必须点名那一项)。伪造用例不依赖仓库当前内容 ——
// 哪天有人把修复拿掉,红的是真 schema 那条,而证伪用例仍然证明着守卫有判别力。

const SCHEMA_PATH = new URL('../prisma/schema.prisma', import.meta.url);
const SCHEMA = readFileSync(SCHEMA_PATH, 'utf8');

const OP = 'OperatorLoginEvent';
const BL = 'BlockedWithdrawalAddress';

/**
 * 取一个 model 的正文,**并把注释整段去掉**。
 *
 * 去注释这一步是承重的,不是顺手:这两个 model 的注释里为了说清「为什么刻意没有
 * 到期列 / 为什么不存完整 IP」,原样写着 `expiresAt` / `status` / `ip` 这些词。
 * 不剥注释的话,下面那些**负向**断言会被自己的解释文字喂饱而恒红(纪律 ②′ 第三种形态:
 * 「注释也算命中」)。
 *
 * 锚点取不到时 `regionFrom` 直接断言失败 —— 负向断言 + 空片段 = 恒真,那是最糟的形态(②ᵃ)。
 */
function modelCode(schema: string, model: string): string {
  const body = regionFrom(schema, `model ${model} {`, '\n}', `TS1 结构守卫·${model}`);
  assert.ok(body.length > 80, `TS1 结构守卫:${model} 只切出 ${body.length} 字,锚点或模型形态变了 —— 守卫会空转`);
  return body.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
}

/** model 正文里的**字段声明行**(已去注释;不含 `@@` 块级属性与首尾行)。 */
function fieldLines(code: string): string[] {
  return code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('@@') && !l.startsWith('model ') && l !== '{' && l !== '}');
}

/** 字段名精确匹配。**不许用 `includes`** —— `ip` 是 `ipMasked` 的前缀,撞名的守卫恒真。 */
function fieldNamed(code: string, name: string): string | undefined {
  return fieldLines(code).find((l) => new RegExp(`^${name}\\s`).test(l));
}

/**
 * 两张新表的结构判定。返回**问题清单**(空数组 = 没问题),每条自带能定位的话。
 *
 * 规格来源(定稿冻结):`docs/prd/2026-09-20-operator-account-security.md` §3.2 / §6
 * 与 `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2 / §6。
 */
export function auditTwoNewTables(schema: string): string[] {
  const problems: string[] = [];

  // ── OperatorLoginEvent ────────────────────────────────────────────────────
  const op = modelCode(schema, OP);

  const opTenant = fieldNamed(op, 'tenantId');
  if (!opTenant) {
    problems.push(`${OP}:没有 tenantId 列 —— 这张表按租户隔离、按租户清理,少了它两件事都做不成`);
  } else if (/^tenantId\s+String\s*\?/.test(opTenant)) {
    problems.push(
      `${OP}.tenantId 被改成了可空 —— 必须非空。可空 = 平台操作员(Operator.tenantId 为 null)`
      + ` 也会落行,而本期产品决定是平台账号不参与(没有租户、没有收件箱,PRD 批3 §3.2);`
      + ` 落进来的那些行谁也不会读、也不会被按租户的清理任务删掉。`,
    );
  }

  const opRel = fieldLines(op).find((l) => /@relation\([^)]*fields:\s*\[operatorId\]/.test(l));
  if (!opRel) {
    problems.push(`${OP}:operatorId 没有到 Operator 的外键关系 —— 删了操作员会留下一堆孤儿登录行`);
  } else if (!/onDelete:\s*Cascade/.test(opRel)) {
    problems.push(
      `${OP} 到 Operator 的关系少了 onDelete: Cascade —— 删操作员时要么报外键冲突、`
      + `要么留下孤儿行;PRD 批3 §3.2 明写「外键,级联删除」`,
    );
  }

  if (!/@@index\(\[\s*operatorId\s*,\s*createdAt\s*\]\)/.test(op)) {
    problems.push(
      `${OP}:缺 @@index([operatorId, createdAt]) —— 陌生设备判定每次登录都要按人倒序取最近记录,`
      + `没有这个索引就是全表扫,而它随登录次数线性增长(PRD 批3 §3.2 明写的索引)`,
    );
  }
  if (!/@@index\(\[\s*tenantId\s*,\s*createdAt\s*\]\)/.test(op)) {
    problems.push(
      `${OP}:缺 @@index([tenantId, createdAt]) —— 保留期清理任务按「租户 + 时间」删(与 LoginEvent 同形),`
      + `没有它清理会全表扫`,
    );
  }

  // 隐私红线(PRD 批3 §6):**不存原始 IP、不存 UA 原文**。
  // 精确按字段名判,`ipMasked` / `deviceLabel` 不许被误伤。
  for (const banned of ['ip', 'userAgent', 'ua', 'rawIp']) {
    if (fieldNamed(op, banned)) {
      problems.push(
        `${OP} 多出了 ${banned} 列 —— 这张表不许存原始 IP 与 UA 原文(PRD 批3 §6)。`
        + `完整 IP 已经在 OperatorSession.ip 上;玩家表 LoginEvent 那条 ip 列是为租户后台的`
        + `用户列表加的,操作员侧没有这个需求,别照抄过来`,
      );
    }
  }

  // 与 LoginEvent 同一份判定函数共用入参 —— 这几列的**可空性**必须逐字一致,
  // 否则同一个 loginVerdict 在两张表上看到的「有没有值」含义不同。
  const opShape: Array<[string, RegExp, string]> = [
    ['deviceHash', /^deviceHash\s+String\s*$/, 'String(非空)'],
    ['deviceLabel', /^deviceLabel\s+String\s*$/, 'String(非空)'],
    ['country', /^country\s+String\s*\?/, 'String?(可空 = 解析不出,fail-open)'],
    ['ipMasked', /^ipMasked\s+String\s*\?/, 'String?(与 LoginEvent 同)'],
    ['newDevice', /^newDevice\s+Boolean\s+@default\(false\)/, 'Boolean @default(false)'],
    ['newCountry', /^newCountry\s+Boolean\s+@default\(false\)/, 'Boolean @default(false)'],
    ['notifiedAt', /^notifiedAt\s+DateTime\s*\?/, 'DateTime?(可空 = 没通知的三种情形)'],
    ['createdAt', /^createdAt\s+DateTime\s+@default\(now\(\)\)/, 'DateTime @default(now())'],
  ];
  for (const [name, re, want] of opShape) {
    const line = fieldNamed(op, name);
    if (!line) problems.push(`${OP}:缺 ${name} 列(应为 ${want})`);
    else if (!re.test(line.replace(/\s+/g, ' ').trim())) {
      problems.push(
        `${OP}.${name} 的类型/可空性变了(现为「${line.trim()}」,应为 ${want})——`
        + ` 它与玩家表 LoginEvent 共用同一份 loginDeviceSpec 判定,一边改了另一边会静默走错分支`,
      );
    }
  }

  // ── BlockedWithdrawalAddress ──────────────────────────────────────────────
  const bl = modelCode(schema, BL);

  if (!/@@unique\(\[\s*tenantId\s*,\s*family\s*,\s*address\s*\]\)/.test(bl)) {
    problems.push(
      `${BL}:缺 @@unique([tenantId, family, address]) —— 少了它同一个地址能被拉黑成好几行,`
      + `而「移除」只会删掉其中一行,运营点完移除玩家仍然提不出去(PRD 批5 §3.2 明写的唯一键)`,
    );
  }
  if (!/@@index\(\[\s*tenantId\s*\]\)/.test(bl)) {
    problems.push(`${BL}:缺 @@index([tenantId])(PRD 批5 §3.2 明写)`);
  }

  // 「在表里 = 被拉黑,删行 = 移除」—— 没有到期、没有状态。
  const stateLike = fieldLines(bl).filter((l) =>
    /^(expiresAt|expiry|expireAt|validUntil|until|status|state|active|enabled|disabled|revokedAt|removedAt|deletedAt)\s/i.test(l),
  );
  if (stateLike.length) {
    problems.push(
      `${BL} 多出了到期 / 状态类的列(${stateLike.map((l) => l.split(/\s+/)[0]).join(', ')})——`
      + ` PO 定「在表里 = 被拉黑,删行 = 移除」,不许有第二种表达方式。多一列的形态是:`
      + `运营在后台看着这条躺在列表里,而拦截那一侧只读「行在不在」,玩家照样提得出去,零报错`,
    );
  }

  for (const [name, re, want] of [
    ['tenantId', /^tenantId\s+String\s*$/, 'String(非空)'],
    ['family', /^family\s+String\s*$/, 'String(非空,取值与 WithdrawalAddress.family 同一套)'],
    ['address', /^address\s+String\s*$/, 'String(非空,存规范化后的地址)'],
    ['reason', /^reason\s+String\s*$/, 'String(**非空**:事后唯一能回答「为什么拉黑」的东西)'],
    ['createdById', /^createdById\s+String\s*$/, 'String(非空,Operator.id)'],
    ['createdAt', /^createdAt\s+DateTime\s+@default\(now\(\)\)/, 'DateTime @default(now())'],
  ] as Array<[string, RegExp, string]>) {
    const line = fieldNamed(bl, name);
    if (!line) problems.push(`${BL}:缺 ${name} 列(应为 ${want})`);
    else if (!re.test(line.replace(/\s+/g, ' ').trim())) {
      problems.push(`${BL}.${name} 的类型/可空性不对(现为「${line.trim()}」,应为 ${want})`);
    }
  }

  // createdById 若哪天挂了外键,**绝不许是级联删**:删掉一个离职操作员会把他拉黑过的
  // 地址全部放行 —— 一道闸静默消失,而删人那一刻没有任何信号提示你去查提现。
  const blCascade = fieldLines(bl).filter((l) =>
    /@relation\([^)]*fields:\s*\[createdById\][^)]*onDelete:\s*Cascade/.test(l),
  );
  if (blCascade.length) {
    problems.push(
      `${BL}.createdById 挂上了 onDelete: Cascade —— 删一个离职操作员就会把他拉黑过的地址`
      + `全部放行。「谁干的」这类列本仓库一律不建 FK(NotificationBatch.operatorId 等先例)`,
    );
  }

  return problems;
}

/**
 * 上报捕获归属的判定(纯函数,可喂伪造的集合)。
 *
 * **这条守卫补的是一个明写在 PRD 里的盲区**:`test/capture.test.ts` 只判「每个 model 在两个
 * 集合里恰好出现一次」—— 把表放进**错的**那一边,它一条都不会红。而选错的后果是静默的:
 * 自托管实例每次后台登录多一条上报事件,设备指纹与地理离开租户服务器。
 */
export function auditCaptureSides(excluded: Set<string>, included: Set<string>): string[] {
  const problems: string[] = [];

  // 先钉两张**先例**表的归属:下面四条的依据全部来自「照 X 的先例」,
  // 先例自己漂了的话,依据就不成立了,得有人回来重新评估(而不是继续照抄一个已经变了的东西)。
  if (!excluded.has('LoginEvent')) {
    problems.push('先例漂了:LoginEvent 不在 CAPTURE_EXCLUDED_TABLES —— OperatorLoginEvent 的归属依据要重新评估');
  }
  if (!included.has('WithdrawalAddress')) {
    problems.push('先例漂了:WithdrawalAddress 不在 CAPTURE_INCLUDED_TABLES —— 黑名单表的归属依据要重新评估');
  }

  if (!excluded.has(OP)) {
    problems.push(
      `${OP} 不在 CAPTURE_EXCLUDED_TABLES —— 它必须**排除**(PRD 批3 §6,与 LoginEvent 同口径):`
      + `设备指纹 + 地理 + 对具体的人做出的判断,没有理由离开租户服务器,中心侧也没有代码读它;`
      + `量 ∝ 后台登录次数`,
    );
  }
  if (included.has(OP)) {
    problems.push(`${OP} 出现在 CAPTURE_INCLUDED_TABLES —— 选错了集合,它必须排除(理由同上)`);
  }

  if (!included.has(BL)) {
    problems.push(
      `${BL} 不在 CAPTURE_INCLUDED_TABLES —— 它必须**上报**(照 WithdrawalAddress 先例):`
      + `租户对链上地址(公开信息)做的风控处置、低频写,中心做跨租户监管时要看得到`,
    );
  }
  if (excluded.has(BL)) {
    problems.push(`${BL} 出现在 CAPTURE_EXCLUDED_TABLES —— 选错了集合,它必须上报(理由同上)`);
  }

  return problems;
}

// ── 正向:真 schema / 真登记册必须零问题 ────────────────────────────────────

test('TS1:两张新表的结构符合两份 PRD 的规格', () => {
  // 前置断言防空转:两个 model 真的在 schema 里,否则下面全是「找不到锚点」以外的空转。
  assert.match(SCHEMA, new RegExp(`^model ${OP} \\{`, 'm'), `schema 里没有 model ${OP}`);
  assert.match(SCHEMA, new RegExp(`^model ${BL} \\{`, 'm'), `schema 里没有 model ${BL}`);
  assert.deepEqual(auditTwoNewTables(SCHEMA), []);
});

test('TS1:两张新表的上报捕获归属选对了集合(capture.test.ts 只判二选一,选错不会红)', () => {
  assert.deepEqual(auditCaptureSides(CAPTURE_EXCLUDED_TABLES, CAPTURE_INCLUDED_TABLES), []);
});

// ── 反向:喂故意缺一项的伪造文本,守卫必须点名那一项 ────────────────────────
//
// 每条都断言「问题清单里有一条提到了被拆的那个东西」,而不是只断言「清单非空」——
// 纪律 ②ᵉ:看到了错误 ≠ 看到了你要的那个错误。

/** 在伪造文本里找一条点了名的问题;找不到就把整份清单打出来,别让人猜。 */
function assertNames(problems: string[], needle: string | RegExp, what: string) {
  const re = typeof needle === 'string' ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : needle;
  assert.ok(
    problems.some((p) => re.test(p)),
    `拆掉「${what}」之后,守卫没有点名它。实际报出的问题:\n${problems.length ? problems.join('\n') : '(一条都没有 —— 守卫是空的)'}`,
  );
}

test('TS1 反向:拿掉 OperatorLoginEvent 的 (operatorId, createdAt) 索引 → 必须红并点名', () => {
  const broken = SCHEMA.replace('@@index([operatorId, createdAt])\n  /// 保留期清理', '/// 保留期清理');
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— 被替换的那段文字变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), '@@index([operatorId, createdAt])', 'OperatorLoginEvent 的判定索引');
});

test('TS1 反向:把 OperatorLoginEvent.tenantId 改成可空 → 必须红并说清平台操作员那件事', () => {
  const broken = SCHEMA.replace(/(model OperatorLoginEvent \{[\s\S]*?)\n  tenantId   String\n/, '$1\n  tenantId   String?\n');
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— tenantId 那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), /tenantId 被改成了可空/, 'OperatorLoginEvent.tenantId 的非空');
});

test('TS1 反向:拿掉 operator 关系的级联删 → 必须红并点名 onDelete: Cascade', () => {
  const broken = SCHEMA.replace(
    /(model OperatorLoginEvent \{[\s\S]*?)operator Operator @relation\(fields: \[operatorId\], references: \[id\], onDelete: Cascade\)/,
    '$1operator Operator @relation(fields: [operatorId], references: [id])',
  );
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— operator 关系那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), 'onDelete: Cascade', 'OperatorLoginEvent 的级联删');
});

test('TS1 反向:给 OperatorLoginEvent 加一列原始 IP → 必须红(隐私红线)', () => {
  // ⚠️ 必须**限定在本 model 内**替换:`ipMasked String?` 在 LoginEvent 里也有一模一样的一行,
  // 而它排在前面 —— 裸 `String.replace` 会改到玩家那张表上去,本守卫看都不看,证伪当场空转。
  const broken = SCHEMA.replace(
    /(model OperatorLoginEvent \{[\s\S]*?)\n  ipMasked String\?\n/,
    '$1\n  ipMasked String?\n  ip       String?\n',
  );
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— ipMasked 那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), /多出了 ip 列/, 'OperatorLoginEvent 不存原始 IP 这条红线');
});

test('TS1 反向:拿掉黑名单表的唯一键 → 必须红并点名', () => {
  const broken = SCHEMA.replace('@@unique([tenantId, family, address])', '// 唯一键被拿掉了');
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— 唯一键那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), '@@unique([tenantId, family, address])', '黑名单表的唯一键');
});

test('TS1 反向:给黑名单表加一个到期列 → 必须红并点名「无到期 / 状态列」', () => {
  const broken = SCHEMA.replace(
    /(model BlockedWithdrawalAddress \{[\s\S]*?)\n  createdAt   DateTime @default\(now\(\)\)/,
    '$1\n  expiresAt   DateTime?\n  createdAt   DateTime @default(now())',
  );
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— createdAt 那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), /到期 \/ 状态类的列/, '黑名单表「无到期 / 状态列」');
});

test('TS1 反向:黑名单表的 reason 改成可空 → 必须红(原因必填)', () => {
  const broken = SCHEMA.replace(/(model BlockedWithdrawalAddress \{[\s\S]*?)\n  reason String\n/, '$1\n  reason String?\n');
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— reason 那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), /reason 的类型\/可空性不对/, '黑名单表的原因必填');
});

test('TS1 反向:给 createdById 挂级联删 → 必须红(删离职操作员不许放行被拉黑的地址)', () => {
  const broken = SCHEMA.replace(
    '  createdById String\n',
    '  createdById String\n  creator Operator @relation(fields: [createdById], references: [id], onDelete: Cascade)\n',
  );
  assert.notEqual(broken, SCHEMA, '伪造没生效 —— createdById 那一行的写法变了,这条证伪在空转');
  assertNames(auditTwoNewTables(broken), /createdById 挂上了 onDelete: Cascade/, 'createdById 不许级联删');
});

test('TS1 反向:把两张表放进错的捕获集合 → 必须各自点名(这正是 capture.test.ts 看不见的那一半)', () => {
  const ex = new Set(CAPTURE_EXCLUDED_TABLES);
  const inc = new Set(CAPTURE_INCLUDED_TABLES);
  // 注意是**搬**不是**加**:加进另一边会被 capture.test.ts 的「不得同时出现」逮到,
  // 而搬过去它照样全绿 —— 那才是这条守卫存在的理由。
  ex.delete(OP); inc.add(OP);
  inc.delete(BL); ex.add(BL);
  const problems = auditCaptureSides(ex, inc);
  assertNames(problems, `${OP} 不在 CAPTURE_EXCLUDED_TABLES`, 'OperatorLoginEvent 必须排除');
  assertNames(problems, `${OP} 出现在 CAPTURE_INCLUDED_TABLES`, 'OperatorLoginEvent 不许上报');
  assertNames(problems, `${BL} 不在 CAPTURE_INCLUDED_TABLES`, '黑名单表必须上报');
  assertNames(problems, `${BL} 出现在 CAPTURE_EXCLUDED_TABLES`, '黑名单表不许排除');
});

test('TS1 反向:先例表的归属漂了也要红(依据不成立时别继续照抄)', () => {
  const ex = new Set(CAPTURE_EXCLUDED_TABLES);
  ex.delete('LoginEvent');
  assertNames(auditCaptureSides(ex, CAPTURE_INCLUDED_TABLES), /先例漂了:LoginEvent/, 'LoginEvent 先例');
  const inc = new Set(CAPTURE_INCLUDED_TABLES);
  inc.delete('WithdrawalAddress');
  assertNames(auditCaptureSides(CAPTURE_EXCLUDED_TABLES, inc), /先例漂了:WithdrawalAddress/, 'WithdrawalAddress 先例');
});

test('TS1:锚点丢了要炸,不许切出空串继续跑(纪律 ②ᵃ 的自检)', () => {
  // 把 model 头改名 → regionFrom 必须直接失败,而不是让上面那些负向断言恒真。
  const renamed = SCHEMA.replace(`model ${BL} {`, 'model XBlockedWithdrawalAddressX {');
  assert.notEqual(renamed, SCHEMA, '伪造没生效');
  assert.throws(() => auditTwoNewTables(renamed), /找不到起点锚点/);
});
