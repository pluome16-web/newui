import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RISK_TYPE_LABELS } from '../src/lib/riskTypeLabels';
import { regionFrom } from './sliceAt';

// 守卫 · `RiskFlag` 的 schema 注释与「最近命中时间」列(战役「风控与审计整改」批 2 · T21)
//
// ── 守什么、为什么 ──────────────────────────────────────────────────────────────
// ① `lastHitAt DateTime?` 必须在,且**不许有默认值**。行为型案件累加靠「空 = 从未累加过」
//    这个信号:读侧空就回落 `createdAt`,事件型永远为空。给它 `@default(now())` 之后
//    每一行都有值,「有没有累加过」这件事在库里就再也分不出来了 —— 而代码照样跑、不报错。
// ② `type` 的注释必须列全**会写进这一列**的类型。盘点 F2 撞到的形态:注释停在 4 种,
//    而实际写入的有 19 种 —— 注释不会报错、不会红,只会让下一个人按一份过期清单做判断。
//    键取自 `RISK_TYPE_LABELS`(唯一登记表)**真实的 `Object.keys`**,不是从源码正则扒的:
//    表里有三个键是计算键(`[UNANCHORED_CREDIT_FLAG]` 之类),正则会漏掉它们而守卫照样绿。
//    以后往登记表里加一种告警却没补 schema 注释,这条会红(纪律 ②「知识要落到会红的东西上」)。
//
// ── `high_risk_user` 为什么除外 ────────────────────────────────────────────────
// 它登记在 `RISK_TYPE_LABELS` 里,但**只作提现复核原因出现、不建风控标记**(见该文件对它的
// 注释与 PRD `2026-09-18-risk-case-model.md` 的 3.1),所以它不会写进 `RiskFlag.type`,
// 注释里不要求列它。但也**不断言它整个缺席** —— 那会把「为什么少了一个」这句说明锁住,
// 下一个人数到 19 个键会以为漏了。改成:它可以出现,但出现的那一行必须说清它是被排除的。
//
// ── 为什么判定抽成纯函数 ───────────────────────────────────────────────────────
// `auditRiskFlagModel` 只吃一段 schema 文本,所以证伪不必去改仓库里的文件:下面直接喂
// 三份构造样例(缺一个类型 / 没有列 / 列带默认值),证明这三个方向各自真的会被点名。
// 只断言「仓库当前内容通过」的守卫,证明不了它在内容变坏时会红。

const SCHEMA_PATH = new URL('../prisma/schema.prisma', import.meta.url);

/** 不写进 `RiskFlag.type` 的登记类型(理由见文件头)。 */
const NOT_A_FLAG_TYPE = 'high_risk_user';
/** `high_risk_user` 出现时,同一行必须说清它为什么不在清单里。 */
const EXCLUSION_WORDING = '不建风控标记';

/** `RiskFlag` 这一段 schema 的问题清单;空数组 = 合格。每条问题都点名具体是哪一项。 */
export function auditRiskFlagModel(schema: string, typeKeys: readonly string[]): string[] {
  const model = regionFrom(schema, 'model RiskFlag {', '\n}\n', 'T21 · RiskFlag 模型');
  const problems: string[] = [];

  // ① 最近命中时间列
  const lines = model.split('\n');
  const lastHit = lines.find((l) => /^\s*lastHitAt\s/.test(l));
  if (!lastHit) {
    problems.push('缺列 lastHitAt:行为型案件累加没有地方记「最近一次命中时间」');
  } else {
    // 只校验类型 token 本身 —— 属性(哪怕是不该有的 `@default`)交给下一条各报各的,
    // 合在一条正则里的话「加了默认值」会同时触发两条问题,证伪时数不清是哪一项红的。
    if (!/^\s*lastHitAt\s+DateTime\?(\s|$)/.test(lastHit)) {
      problems.push(`lastHitAt 的类型必须是可空的 DateTime?,现在是:${lastHit.trim()}`);
    }
    if (/@default/.test(lastHit)) {
      problems.push('lastHitAt 不许有默认值:读侧靠「空 = 从未累加过」回落 createdAt,给了默认值这个信号就没了');
    }
  }

  // ② type 的注释区 = 该字段行上方**连续**的注释行 + 该字段行本身(行尾注释也算)
  const typeIdx = lines.findIndex((l) => /^\s*type\s+String\b/.test(l));
  if (typeIdx < 0) return [...problems, '在 model RiskFlag 里找不到 type 字段 —— 守卫已失去目标'];
  const commentLines: string[] = [];
  for (let i = typeIdx - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) commentLines.unshift(lines[i]);
  commentLines.push(lines[typeIdx]);
  const comment = commentLines.join('\n');

  for (const key of typeKeys) {
    if (key === NOT_A_FLAG_TYPE) continue;
    // 边界匹配:`large_bet` 是 `large_bet_x` 的前缀,用 includes 的话改错名字也照样绿。
    if (!new RegExp(`(^|[^A-Za-z0-9_])${key}([^A-Za-z0-9_]|$)`).test(comment)) {
      problems.push(`type 的注释里没有列出「${key}」—— 登记表里加了一种告警,schema 注释没跟上`);
    }
  }
  for (const line of commentLines.filter((l) => l.includes(NOT_A_FLAG_TYPE))) {
    if (!line.includes(EXCLUSION_WORDING)) {
      problems.push(
        `type 的注释提到了 ${NOT_A_FLAG_TYPE},但没说明它「${EXCLUSION_WORDING}」—— 它只作提现复核原因,别混进可写入类型清单`,
      );
    }
  }
  return problems;
}

test('T21 ① RiskFlag 有可空无默认值的 lastHitAt,且 type 注释列全了会写入的类型', () => {
  const keys = Object.keys(RISK_TYPE_LABELS);
  // 前置断言:登记表塌了(import 失败 / 表被清空)时,下面的循环会一条都不跑而全绿。
  assert.ok(keys.length >= 20, `登记表只剩 ${keys.length} 个类型,守卫会空转 —— 先看 riskTypeLabels.ts`);
  assert.ok(keys.includes(NOT_A_FLAG_TYPE), `登记表里应有 ${NOT_A_FLAG_TYPE},它是本守卫唯一的例外项`);

  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  assert.deepEqual(auditRiskFlagModel(schema, keys), []);
});

test('T21 ② 判定本身会红:缺类型 / 缺列 / 列带默认值 / 例外项没写明,四个方向各自被点名', () => {
  const good = `
// Risk flags.
model RiskFlag {
  id        String   @id @default(cuid())
  // 会写进本列的全部类型:
  // alpha | beta
  // 登记表里还有一个 high_risk_user,它只作提现复核原因出现、不建风控标记,所以不会写进本列。
  type      String
  createdAt DateTime @default(now())
  lastHitAt DateTime?
}

enum X {
  A
}
`;
  const keys = ['alpha', 'beta', NOT_A_FLAG_TYPE];
  assert.deepEqual(auditRiskFlagModel(good, keys), [], '正常样例必须通过,否则下面几条红得没有意义');

  const missingType = auditRiskFlagModel(good.replace(' | beta', ''), keys);
  assert.equal(missingType.length, 1);
  assert.match(missingType[0], /beta/);

  const missingCol = auditRiskFlagModel(good.replace('  lastHitAt DateTime?\n', ''), keys);
  assert.equal(missingCol.length, 1);
  assert.match(missingCol[0], /缺列 lastHitAt/);

  const withDefault = auditRiskFlagModel(
    good.replace('lastHitAt DateTime?', 'lastHitAt DateTime? @default(now())'),
    keys,
  );
  assert.equal(withDefault.length, 1);
  assert.match(withDefault[0], /不许有默认值/);

  // 排除说明被改掉(有人把那句话改成「它也在这一列里」)也要点名
  const badExclusion = auditRiskFlagModel(
    good.replace('它只作提现复核原因出现、不建风控标记,所以不会写进本列', '它也会写进本列'),
    keys,
  );
  assert.equal(badExclusion.length, 1);
  assert.match(badExclusion[0], new RegExp(NOT_A_FLAG_TYPE));
});

test('T21 ③ 切不到 RiskFlag 段时守卫要炸,不许切出空串恒绿', () => {
  assert.throws(() => auditRiskFlagModel('model Other {\n  id String\n}\n', ['alpha']), /找不到起点锚点/);
});
