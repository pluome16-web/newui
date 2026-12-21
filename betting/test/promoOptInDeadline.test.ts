import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { enrollSelfRefusal } from '../src/lib/promoOptIn';
import { parseRuleSpec, windowEnded } from '../src/lib/promoRules';
import { regionFrom } from './sliceAt';

// 报名接口的截止检查(2026-12-21,战役 new-ui-v2 X14 · PO D-712 Q11 8③A)。
//
// 缺陷形态:玩家页在活动 `spec.window.endsAt` 过了之后整张卡下线(`listPlayerPromotions` 用
// `windowEnded` 滤掉),但 `POST /api/promotions/enroll` → `enrollSelf` 只查了「本租户 · ACTIVE ·
// 要求报名」三样 —— 而**没有任何进程会把过期活动自动改成 ENDED**,所以直接打接口仍能报上名
// (复现见 `docs/campaigns/2026-12-19-new-ui-v2/verify/X14/summary.md`)。
//
// 分两半(纪律 ②⁗:纯函数守卫不覆盖接线):① ② 喂 `parseRuleSpec` 能解析的真实配置与真实时刻,
// 跑纯核对 `enrollSelfRefusal`;③ 钉「玩家页与接口用的是同一份截止判定」(`promoRules.windowEnded`)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 先滤掉注释行 —— 注释里写着要守的那个名字,不滤的话断言恒真(纪律 ②′)。 */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const ENDED_TEXT = '活动已结束,不能再参与';

/** 一条要求报名的充值活动(形状同 `scripts/e2e-promo-opt-in.ts` 的 depositSpec)。 */
function optInSpec(endsAt: string | null) {
  return {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '5000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 5 } },
    budgetRef: { kind: 'rule', mode: 'strict' },
    optIn: {},
  };
}

/** 存库形状的规则(`enrollSelf` 从库里取的就是 status + 原始 spec)。先过一遍真实解析,解析不了就不是在测截止。 */
function activeRule(endsAt: string | null) {
  const spec = optInSpec(endsAt);
  const parsed = parseRuleSpec(spec);
  assert.ok(parsed.ok, `夹具配置必须能被 parseRuleSpec 解析 —— 否则拒绝来自「配置坏了」而不是截止:${JSON.stringify(parsed)}`);
  return { status: 'ACTIVE', spec };
}

const END = '2026-12-20T15:59:59.999Z'; // 积木台的结束日 = 那天 23:59:59.999(新加坡时间)
const END_MS = new Date(END).getTime();

test('① 过期活动报名被拒:状态仍是 ACTIVE、`endsAt` 已过 → 接口必须拒绝并说人话', () => {
  const rule = activeRule(END);
  const anHourLater = new Date(END_MS + 60 * 60_000);
  assert.equal(
    enrollSelfRefusal(rule, anHourLater), ENDED_TEXT,
    '过期活动还能报名:endsAt 已过一小时、状态仍 ACTIVE,enrollSelfRefusal 没有拒绝(截止检查缺失)',
  );
  // 对照组(纪律 ②⁶):同一条活动在截止前能报 —— 一个「无条件拒绝」的实现过不了这一条。
  assert.equal(enrollSelfRefusal(rule, new Date(END_MS - 60 * 60_000)), null, '截止前一小时必须能报名');
  // 没有结束时刻的活动一直能报。
  assert.equal(enrollSelfRefusal(activeRule(null), new Date('2099-01-01T00:00:00Z')), null, '没有 endsAt = 长期有效,任何时刻都能报');
  // 原有三道核对不受影响:状态不是 ACTIVE 仍按原文案拒。
  assert.equal(enrollSelfRefusal({ ...rule, status: 'PAUSED' }, new Date(END_MS - 1)), '活动当前不可参与');
});

test('② 边界:截止时刻那一毫秒仍能报,过一毫秒起不能报 —— 与玩家页、发放侧同一口径(`endsAt < now` 才算结束)', () => {
  const rule = activeRule(END);
  assert.equal(enrollSelfRefusal(rule, new Date(END_MS - 1)), null, '截止前一毫秒必须能报名');
  assert.equal(
    enrollSelfRefusal(rule, new Date(END_MS)), null,
    '截止那一毫秒被拒了:比较方向偏了一刻 —— 玩家页此刻仍列着这张卡、发放侧此刻的充值仍算数(`endsAt < occurredAt` 才跳过)',
  );
  assert.equal(
    enrollSelfRefusal(rule, new Date(END_MS + 1)), ENDED_TEXT,
    '截止后一毫秒还能报名:比较方向偏了一刻(或截止检查缺失)',
  );
});

test('③ 一份判定:接口拒绝与玩家页下线用的是同一个 `promoRules.windowEnded`,接口里不另写截止比较', () => {
  const optIn = code(read('src/lib/promoOptIn.ts'));
  assert.match(
    optIn, /import \{[^}]*\bwindowEnded\b[^}]*\} from '\.\/promoRules'/,
    '报名接口没有从 promoRules 引 windowEnded —— 截止判定不是玩家页那一份',
  );
  // 不许为了拿这个函数去引 promoPlayer:promoPlayer 引着 promoOptIn,成环后 deposits 一族模块初始化失败(实测)。
  assert.doesNotMatch(optIn, /from '\.\/promoPlayer'/, '报名接口引了 promoPlayer —— 与 promoPlayer → promoOptIn 成环');
  const refusal = regionFrom(optIn, 'export function enrollSelfRefusal(', '\n}', '报名核对');
  assert.match(refusal, /windowEnded\(parsed\.spec, now\)/, '报名核对里没有调 windowEnded(parsed.spec, now) —— 截止判定没接上共用函数');
  assert.doesNotMatch(
    optIn, /endsAt/,
    '报名接口里另写了一份截止比较(出现了 endsAt)—— 截止时刻的判定只许 promoRules.windowEnded 一份',
  );
  const self = regionFrom(optIn, 'export async function enrollSelf(', '\n}\n', '玩家自己报名');
  assert.match(self, /enrollSelfRefusal\(rule, now\)/, 'enrollSelf 没有经 enrollSelfRefusal 核对 —— 接口拒绝没接上');

  const player = code(read('src/lib/promoPlayer.ts'));
  assert.match(
    player, /import \{[^}]*\bwindowEnded\b[^}]*\} from '\.\/promoRules'/,
    '玩家页没有从 promoRules 引 windowEnded —— 两边用的不是同一份',
  );
  assert.doesNotMatch(player, /function windowEnded\(/, '玩家页里又定义了一份 windowEnded —— 截止判定只许 promoRules 一份');
  const list = regionFrom(player, 'export async function listPlayerPromotions(', '\n}', '玩家活动列表');
  assert.match(list, /!windowEnded\(p\.spec\.spec, now\)/, '玩家页不再用 windowEnded 下线过期活动 —— 两边口径会分叉');

  // 行为对拍:截止前后一串时刻,接口拒不拒 ⇔ 玩家页判不判结束。
  const rule = activeRule(END);
  const parsed = parseRuleSpec(rule.spec);
  assert.ok(parsed.ok);
  for (const d of [-86_400_000, -1, 0, 1, 86_400_000]) {
    const at = new Date(END_MS + d);
    assert.equal(
      enrollSelfRefusal(rule, at) === ENDED_TEXT, windowEnded(parsed.spec, at),
      `偏移 ${d}ms:接口拒绝与玩家页下线不一致`,
    );
  }
});

test('④ 截止后已报过名的人再点:同样拒绝(不走幂等返回第一次时刻)—— 截止核对在落库之前', () => {
  // 我选了「拒绝」,理由:幂等那条注释的意图是「活动开着时重复点不报错、不把起算点往后推」;
  // 活动被运营点「结束」(status=ENDED)时已报名的人再点**本来就**被第②道拒绝,时间窗到期是同一件事的
  // 第二个来源(见 promoRules.windowEnded 注释),按同一先例处理。拒绝不删不改已有报名行。
  const self = regionFrom(code(read('src/lib/promoOptIn.ts')), 'export async function enrollSelf(', '\n}\n', '玩家自己报名');
  const iCheck = self.indexOf('enrollSelfRefusal(rule, now)');
  const iEnroll = self.indexOf('return enroll(');
  assert.ok(iCheck >= 0 && iEnroll >= 0, '找不到核对或落库那一行');
  assert.ok(iCheck < iEnroll, '截止核对必须在落库(含幂等回读)之前 —— 否则已报名的人截止后再点会拿到 200');
  // 核对本身不看报名表:签名里没有任何报名事实,已报 / 未报得到同一个结论。
  assert.equal(enrollSelfRefusal.length, 2, 'enrollSelfRefusal 只收 (rule, now) 两个入参');
});
